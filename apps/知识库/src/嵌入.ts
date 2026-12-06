import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { 索引行, 筛选条件 } from './sqlite.ts';
import {
  按块标识取行,
  查询向量邻居,
  是否降权,
  清除当前向量规格,
  登记当前向量规格,
  默认向量维度,
  搜索块,
  搜索文件名标题命中,
} from './sqlite.ts';

export { 默认向量维度, 清除当前向量规格 };

// 加载模型时探到实际维度后登记，开库时就能按它建或重建 vec0 表。
export function 登记嵌入模型(模型名: string, 维度: number): void {
  登记当前向量规格(模型名, 维度);
}

// 官方 BAAI 仓库没有 ONNX，用转好 ONNX 的同权重版本；换模型改范围配置里的「嵌入模型」后重建向量。
export const 默认嵌入模型名 = 'Xenova/bge-small-zh-v1.5';
// BGE 中文版短查询要加这条指令前缀，文档段落不加。
export const 查询前缀 = '为这个句子生成表示以用于检索相关文章：';
export const 默认向量段上限 = 500;

export type 嵌入函数 = (
  文本: string,
  选项?: { 是查询?: boolean },
) => Promise<number[] | Float32Array>;

export interface 嵌入加载选项 {
  缓存目录?: string;
}

// 进程内跑模型：模型文件缓存到应用数据目录，首次下载约 90MB，之后读本地缓存。
// 下载、加载或断网失败时返回 undefined，调用方据此降级为只按字面找，不抛错。
export async function 加载嵌入函数(
  模型名: string,
  选项: 嵌入加载选项 = {},
): Promise<嵌入函数 | undefined> {
  try {
    const 模块 = await import('@huggingface/transformers');
    if (选项.缓存目录 !== undefined && 选项.缓存目录 !== '') {
      模块.env.cacheDir = 选项.缓存目录;
    }
    const 提取器 = (await 模块.pipeline('feature-extraction', 模型名, {
      dtype: 'fp32',
    })) as unknown as (
      文本: string,
      参数: { pooling: string; normalize: boolean },
    ) => Promise<{ data: Float32Array }>;
    // 首次嵌入先探一次维度：加载模型本来就要做，多一次短串推理，换模型开库就能按新维度建表。
    const 探测 = await 提取器('维度', { pooling: 'cls', normalize: true });
    const 维度 = 探测.data.length;
    if (!Number.isInteger(维度) || 维度 <= 0) return undefined;
    登记嵌入模型(模型名, 维度);
    return async (文本, 调用选项) => {
      const 输入 = 调用选项?.是查询 === true ? 查询前缀 + 文本 : 文本;
      const 输出 = await 提取器(输入, { pooling: 'cls', normalize: true });
      return 输出.data;
    };
  } catch {
    return undefined;
  }
}

// sqlite-vec 装好时带 vec0.dll；拿不到路径就说明没装扩展，向量检索整体降级。
export async function 取向量扩展路径(): Promise<string | undefined> {
  try {
    const 模块 = await import('sqlite-vec');
    return 模块.getLoadablePath();
  } catch {
    return undefined;
  }
}

export function 内容哈希(文本: string): string {
  return createHash('sha1').update(文本).digest('hex');
}

export interface 段信息 {
  段标识: string;
  块标识: string;
  内容: string;
  哈希: string;
}

export interface 段指纹 {
  段标识: string;
  哈希: string;
}

// 向量侧另切 500 字以内的段：模型 max_seq_length 512，800 字的块尾部会被静默截断。
// 段标识沿用「块标识#序号」，把向量段和 FTS5 块关联起来。
export function 切向量段(内容: string, 上限 = 默认向量段上限): string[] {
  const 文本 = 内容.trim();
  if (文本 === '') return [];
  if ([...文本].length <= 上限) return [文本];
  const 段: string[] = [];
  let 当前 = '';
  const 冲 = (): void => {
    const 清理 = 当前.trim();
    if (清理 !== '') 段.push(清理);
    当前 = '';
  };
  for (const 行 of 文本.split(/\r?\n/u)) {
    let 余 = 行;
    while ([...余].length > 上限) {
      if (当前 !== '') 冲();
      const 字符 = [...余];
      段.push(字符.slice(0, 上限).join(''));
      余 = 字符.slice(上限).join('');
    }
    if (余 === '') continue;
    const 候选 = 当前 === '' ? 余 : 当前 + '\n' + 余;
    if ([...候选].length > 上限) {
      冲();
      当前 = 余;
    } else {
      当前 = 候选;
    }
  }
  冲();
  return 段;
}

// 增量：只挑出新块和改过的块。换模型时旧向量作废，全部重算。
export function 挑出需重算的段<T extends 段指纹>(
  当前: T[],
  已有: Map<string, string>,
  换模型: boolean,
): T[] {
  if (换模型) return 当前;
  return 当前.filter((段) => 已有.get(段.段标识) !== 段.哈希);
}

export interface RRF选项 {
  k?: number;
}

export interface 带块标识 {
  块标识: string;
}

// RRF：score(d) = Σ 1/(k + rank)，k 取论文固定值 60；字面、向量、文件名/标题三路各按名次融合。
export function 合并RRF<T extends 带块标识>(
  字面: T[],
  向量: T[],
  选项: RRF选项 = {},
  文件名标题: T[] = [],
): (T & { rrf分值: number })[] {
  const k = 选项.k ?? 60;
  const 分值 = new Map<string, number>();
  const 行表 = new Map<string, T>();
  const 累计 = (列表: T[]): void => {
    列表.forEach((项, 序) => {
      const 名次 = 序 + 1;
      分值.set(项.块标识, (分值.get(项.块标识) ?? 0) + 1 / (k + 名次));
      if (!行表.has(项.块标识)) 行表.set(项.块标识, 项);
    });
  };
  累计(字面);
  累计(向量);
  累计(文件名标题);
  return [...分值.entries()]
    .sort((甲, 乙) => 乙[1] - 甲[1] || 甲[0].localeCompare(乙[0]))
    .map(([块标识, 分]) => ({ ...行表.get(块标识)!, rrf分值: 分 }));
}

export const 只按字面找 = '只按字面找';
export const 混合检索 = '混合检索';

export interface 混合搜索选项 {
  查询词: string;
  嵌入函数: 嵌入函数 | undefined;
  上限?: number;
  筛选?: 筛选条件;
  候选数?: number;
}

export type 混合命中 = 索引行 & { mode: string };

// 字面 FTS5 取 200 条候选，向量 KNN 取 40 条，再把文件名/标题命中的块作为第三路，一起按 RRF 融合。
// 模型不可用、查询向量算不出或向量表没建时，退回字面 + 文件名/标题两路融合，标 mode 为只按字面找。
export async function 搜索混合(db: DatabaseSync, 选项: 混合搜索选项): Promise<混合命中[]> {
  const 向量候选数 = 选项.候选数 ?? 40;
  const 上限 = 选项.上限 ?? 20;
  const 字面候选数 = 200;
  const 字面 = 搜索块(db, 选项.查询词, 字面候选数, 选项.筛选);
  const 文件名标题 = 搜索文件名标题命中(db, 选项.查询词, 字面候选数, 选项.筛选);
  const 只字面 = (): 混合命中[] =>
    合并RRF(字面, [], {}, 文件名标题)
      .sort((甲, 乙) => Number(是否降权(甲)) - Number(是否降权(乙)))
      .slice(0, 上限)
      .map((行) => ({ ...行, mode: 只按字面找 }));
  if (选项.嵌入函数 === undefined) return 只字面();
  let 查询向量: number[] | Float32Array | undefined;
  try {
    查询向量 = await 选项.嵌入函数(选项.查询词, { 是查询: true });
  } catch {
    查询向量 = undefined;
  }
  if (查询向量 === undefined || 查询向量.length === 0) return 只字面();
  let 向量行: 索引行[];
  try {
    const 邻居 = 查询向量邻居(db, 查询向量, 向量候选数);
    const 顺序 = new Map(邻居.map((项, 序) => [项.块标识, 序]));
    向量行 = 按块标识取行(
      db,
      邻居.map((项) => 项.块标识),
      选项.筛选,
    ).sort((甲, 乙) => (顺序.get(甲.块标识) ?? 1e9) - (顺序.get(乙.块标识) ?? 1e9));
  } catch {
    向量行 = [];
  }
  if (向量行.length === 0) return 只字面();
  return 合并RRF(字面, 向量行, {}, 文件名标题)
    .slice(0, 上限)
    .map((行) => ({ ...行, mode: 混合检索 }));
}

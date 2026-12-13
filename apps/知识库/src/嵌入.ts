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

// 外部注入向量时按实际维度登记；内置本地模型已移除，不再自己探测权重维度。
export function 登记嵌入模型(模型名: string, 维度: number): void {
  登记当前向量规格(模型名, 维度);
}

// 内置本地模型已移除：默认模型名为空，外部 API 向量由调用方注入嵌入函数和模型标识。
export const 默认嵌入模型名 = '';
export const 默认向量段上限 = 500;

export type 嵌入函数 = (
  文本: string,
  选项?: { 是查询?: boolean },
) => Promise<number[] | Float32Array>;

export interface 嵌入加载选项 {
  缓存目录?: string;
}

// 内置本地模型已移除：不再动态加载 transformers、不下载权重、不读本地 ONNX 缓存。
// 保留接口给外部调用方：需要 API 向量时自己注入嵌入函数，这里恒返回 undefined。
export function 加载嵌入函数(
  模型名: string,
  选项: 嵌入加载选项 = {},
): Promise<嵌入函数 | undefined> {
  void 模型名;
  void 选项;
  return Promise.resolve(undefined);
}

// 向量扩展不再是内置依赖；内置检索走 SQLite FTS5，扩展路径由外部注入方自己提供。
export function 取向量扩展路径(): Promise<string | undefined> {
  return Promise.resolve(undefined);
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

// 外部注入向量时另切 500 字以内的段，避免超长块被 API 截断；字面检索不使用这些段。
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

// 增量：只挑出新块和改过的块。换外部向量标识时旧向量作废，全部重算。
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

// RRF：score(d) = Σ 1/(k + rank)，k 取论文固定值 60；字面、外部向量、文件名/标题三路各按名次融合。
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

// 字面 FTS5 取 200 条候选，外部注入向量时 KNN 取 40 条，再把文件名/标题命中的块作为第三路，一起按 RRF 融合。
// 没有外部嵌入函数、向量算不出或向量表没建时，退回字面 + 文件名/标题两路融合，标 mode 为只按字面找。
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

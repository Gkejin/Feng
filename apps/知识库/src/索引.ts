import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { 切分文件 } from './切块.ts';
import { 收集配置标记, 枚举待索引文件 } from './范围.ts';
import { 内容哈希, 切向量段, 挑出需重算的段, 只按字面找, 混合检索 } from './嵌入.ts';
import type { 嵌入函数, 段信息 } from './嵌入.ts';
import {
  打开索引数据库,
  读取文件记录,
  读取索引状态,
  读取段哈希,
  删除文件索引,
  删除段标识,
  清空索引,
  清空向量,
  统计块数,
  写入块索引,
  写入向量,
  写入索引状态,
  向量模型状态键,
} from './sqlite.ts';
import type { 索引结果, 范围配置, 文件记录, 文本块 } from './类型.ts';

export type 建索引结果 = 索引结果 & { 跳过清单: string[] };

export interface 索引选项 {
  数据库路径: string;
  配置: 范围配置;
  // 兼容旧调用方；内置增量索引不再加载任何向量扩展。
  vec扩展路径?: string;
  全量?: boolean;
}

// 范围配置变了（新加一个文档目录、改了名称）时，只有「所在范围」或「相对路径」变了的文件要重切；
// 其余文件内容和块都不受影响，不必整库重建（2026-12-10：加 docs/测试状态 一项，600 个文件全被重切，一次 44 秒）。
function 文件已变(
  当前: 文件记录,
  旧记录: { 修改时间毫秒: number; 大小: number; 范围: string; 相对路径: string } | undefined,
): boolean {
  return (
    旧记录?.修改时间毫秒 !== 当前.修改时间毫秒 ||
    旧记录?.大小 !== 当前.大小 ||
    旧记录?.范围 !== 当前.范围 ||
    旧记录?.相对路径 !== 当前.相对路径
  );
}

const 写文件语句 = [
  'INSERT INTO 文件(路径, 相对路径, 范围, 修改时间毫秒, 修改时间, 大小)',
  'VALUES (?, ?, ?, ?, ?, ?)',
].join('\n');

export function 建立索引(选项: 索引选项): 建索引结果 {
  mkdirSync(dirname(选项.数据库路径), { recursive: true });
  const { db } = 打开索引数据库(选项.数据库路径);
  if (选项.全量 === true) 清空索引(db);
  const 跳过清单: string[] = [];
  const 结果: 建索引结果 = {
    扫描文件数: 0,
    新增文件数: 0,
    更新文件数: 0,
    未变文件数: 0,
    删除文件数: 0,
    索引块数: 0,
    跳过清单,
  };
  try {
    const 配置标记 = 收集配置标记(选项.配置);
    const 当前文件表 = new Map<string, 文件记录>();
    const 待索引: 文件记录[] = [];
    for (const 文件 of 枚举待索引文件(选项.配置, 跳过清单)) {
      结果.扫描文件数 += 1;
      当前文件表.set(文件.路径, 文件);
      待索引.push(文件);
    }
    const 旧文件表 = 读取文件记录(db);
    // 一次把「有块的文件路径」全查出来，供下面认「文件记录在、块一条没有」——
    // 逐文件查块数要让 600 个文件跑 600 次查询，补建一次要二十多秒。
    const 有块的路径 = new Set(
      db
        .prepare('SELECT 文件路径 FROM 块')
        .all()
        .map((行) => String(行['文件路径'])),
    );
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [路径] of 旧文件表) {
        if (!当前文件表.has(路径)) {
          删除文件索引(db, 路径);
          结果.删除文件数 += 1;
        }
      }
      for (const 文件 of 待索引) {
        const 旧记录 = 旧文件表.get(文件.路径);
        // 文件记录在、块一条没有（上一次建索引写这个文件时中断过）：也要补切，
        // 否则这份笔记永远进不了检索，文件没改动就永远不会再被重建。
        const 块还在 = 旧记录 === undefined || 有块的路径.has(文件.路径);
        if (!文件已变(文件, 旧记录) && 块还在) {
          结果.未变文件数 += 1;
          continue;
        }
        let 块表: 文本块[];
        try {
          块表 = 切分文件(文件, 选项.配置.单块最多字数);
        } catch {
          console.warn('跳过读不了的文件：' + 文件.路径);
          跳过清单.push(文件.路径);
          continue;
        }
        if (旧记录 !== undefined) 结果.更新文件数 += 1;
        else 结果.新增文件数 += 1;
        删除文件索引(db, 文件.路径);
        db.prepare(写文件语句).run(
          文件.路径,
          文件.相对路径,
          文件.范围,
          文件.修改时间毫秒,
          文件.修改时间,
          文件.大小,
        );
        for (const 块 of 块表) {
          写入块索引(db, {
            ...块,
            标题路径: JSON.stringify(块.标题路径),
          });
        }
      }
      写入索引状态(db, '范围配置', 配置标记);
      db.exec('COMMIT');
    } catch (错误) {
      db.exec('ROLLBACK');
      throw 错误;
    }
    结果.索引块数 = 统计块数(db);
    return 结果;
  } finally {
    db.close();
  }
}

export interface 向量索引选项 {
  数据库路径: string;
  vec扩展路径?: string;
  // 外部 API 向量的标识；不写内置模型名。
  嵌入模型?: string;
  // 不传或向量算错时只按字面找，不抛错。
  嵌入函数?: 嵌入函数;
}

export interface 向量索引结果 {
  模式: string;
  模型: string;
  段数: number;
  重算段数: number;
  换模型: boolean;
}

// 从块表现算段表：块内容按 500 字另切，段标识沿用「块标识#序号」。
function 收集当前段(db: ReturnType<typeof 打开索引数据库>['db']): 段信息[] {
  const 段表: 段信息[] = [];
  for (const 行 of db.prepare('SELECT 块标识, 内容 FROM 块').all()) {
    const 块标识 = String(行['块标识']);
    切向量段(String(行['内容'])).forEach((内容, 序) => {
      段表.push({
        段标识: 块标识 + '#' + String(序),
        块标识,
        内容,
        哈希: 内容哈希(内容),
      });
    });
  }
  return 段表;
}

// 外部向量索引单独一步走：先算完再进事务写库，算得慢时不长时间占着写锁。
// 只给新增和改过的段算；换外部向量标识时旧向量整体作废重算。
export async function 建立向量索引(选项: 向量索引选项): Promise<向量索引结果> {
  const 模型 = 选项.嵌入模型 ?? '';
  const 结果 = (模式: string, 段数 = 0, 重算段数 = 0, 换模型 = false): 向量索引结果 => ({
    模式,
    模型,
    段数,
    重算段数,
    换模型,
  });
  const 嵌入函数 = 选项.嵌入函数;
  if (嵌入函数 === undefined) return 结果(只按字面找);
  const { db, 建表结果 } = 打开索引数据库(选项.数据库路径, 选项.vec扩展路径);
  try {
    if (!建表结果.扩展已加载) return 结果(只按字面找);
    const 换模型 = 读取索引状态(db, 向量模型状态键) !== 模型;
    const 段表 = 收集当前段(db);
    const 已有 = 换模型 ? new Map<string, string>() : 读取段哈希(db);
    const 待算 = 挑出需重算的段(段表, 已有, 换模型);
    const 算好 = new Map<string, Float32Array>();
    try {
      for (const 段 of 待算) {
        const 向量 = await 嵌入函数(段.内容);
        算好.set(段.段标识, 向量 instanceof Float32Array ? 向量 : Float32Array.from(向量));
      }
    } catch {
      // 外部向量算错也不抛给调用方，退回只按字面找。
      return 结果(只按字面找, 段表.length, 0, 换模型);
    }
    const 保留 = new Set(段表.map((段) => 段.段标识));
    const 过期 = [...已有.keys()].filter((标识) => !保留.has(标识));
    db.exec('BEGIN IMMEDIATE');
    try {
      if (换模型) 清空向量(db);
      if (过期.length > 0) 删除段标识(db, 过期);
      for (const 段 of 待算) {
        写入向量(db, 段.段标识, 段.块标识, 算好.get(段.段标识) ?? [], 段.哈希);
      }
      写入索引状态(db, 向量模型状态键, 模型);
      db.exec('COMMIT');
    } catch {
      db.exec('ROLLBACK');
      return 结果(只按字面找, 段表.length, 0, 换模型);
    }
    return 结果(混合检索, 段表.length, 待算.length, 换模型);
  } finally {
    db.close();
  }
}

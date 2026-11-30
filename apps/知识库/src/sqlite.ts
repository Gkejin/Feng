import { DatabaseSync } from 'node:sqlite';

export interface 索引行 {
  块标识: string;
  文件路径: string;
  相对路径: string;
  范围: string;
  标题: string;
  标题层级: number;
  标题路径: string;
  起始行: number;
  结束行: number;
  内容: string;
  修改时间毫秒: number;
  修改时间: string;
  文件大小: number;
  分值?: number;
}

export interface 建表结果 {
  扩展已加载: boolean;
}

function 转行(记录: Record<string, unknown>): 索引行 {
  return {
    块标识: String(记录['块标识']),
    文件路径: String(记录['文件路径']),
    相对路径: String(记录['相对路径']),
    范围: String(记录['范围']),
    标题: String(记录['标题']),
    标题层级: Number(记录['标题层级']),
    标题路径: String(记录['标题路径']),
    起始行: Number(记录['起始行']),
    结束行: Number(记录['结束行']),
    内容: String(记录['内容']),
    修改时间毫秒: Number(记录['修改时间毫秒']),
    修改时间: String(记录['修改时间']),
    文件大小: Number(记录['文件大小']),
  };
}

function 规范路径(路径: string): string {
  return 路径.split(String.fromCharCode(92)).join('/');
}

export function 是否降权(行: 索引行): boolean {
  const 路径 = 规范路径(行.文件路径);
  return (
    行.标题.includes('已作废') ||
    行.标题.includes('（作废）') ||
    路径.includes('/归档/') ||
    路径.startsWith('归档/')
  );
}

function 排序命中(行数组: 索引行[]): 索引行[] {
  return 行数组.sort((甲, 乙) => {
    const 甲降权 = 是否降权(甲) ? 1 : 0;
    const 乙降权 = 是否降权(乙) ? 1 : 0;
    if (甲降权 !== 乙降权) return 甲降权 - 乙降权;
    const 分差 = (甲.分值 ?? 0) - (乙.分值 ?? 0);
    if (分差 !== 0) return 分差;
    const 路径序 = 甲.文件路径.localeCompare(乙.文件路径);
    return 路径序 !== 0 ? 路径序 : 甲.起始行 - 乙.起始行;
  });
}

function 安装扩展(db: DatabaseSync, 扩展路径?: string): boolean {
  if (扩展路径 === undefined) return false;
  db.enableLoadExtension(true);
  try {
    db.loadExtension(扩展路径);
    return true;
  } catch (错误) {
    if (扩展路径.endsWith('sqlite_vec.so') || 扩展路径.endsWith('sqlite_vec.dll')) throw 错误;
    return false;
  }
}

const 建表语句 = [
  'CREATE TABLE IF NOT EXISTS 文件 (',
  '  路径 TEXT PRIMARY KEY,',
  '  相对路径 TEXT NOT NULL,',
  '  范围 TEXT NOT NULL,',
  '  修改时间毫秒 REAL NOT NULL,',
  '  修改时间 TEXT NOT NULL,',
  '  大小 INTEGER NOT NULL',
  ');',
  'CREATE VIRTUAL TABLE IF NOT EXISTS 块 USING fts5(',
  '  块标识 UNINDEXED,',
  '  文件路径 UNINDEXED,',
  '  相对路径 UNINDEXED,',
  '  范围 UNINDEXED,',
  '  标题,',
  '  标题层级 UNINDEXED,',
  '  标题路径 UNINDEXED,',
  '  起始行 UNINDEXED,',
  '  结束行 UNINDEXED,',
  '  内容,',
  '  修改时间毫秒 UNINDEXED,',
  '  修改时间 UNINDEXED,',
  '  文件大小 UNINDEXED,',
  "  tokenize='trigram'",
  ');',
  'CREATE TABLE IF NOT EXISTS 索引状态 (',
  '  键 TEXT PRIMARY KEY,',
  '  值 TEXT NOT NULL',
  ');',
].join('\n');

export function 打开索引数据库(
  数据库路径: string,
  vec扩展路径?: string,
): { db: DatabaseSync; 建表结果: 建表结果 } {
  const db = new DatabaseSync(数据库路径, { allowExtension: true });
  db.exec('PRAGMA journal_mode = WAL');
  const 扩展已加载 = 安装扩展(db, vec扩展路径);
  db.exec(建表语句);
  return { db, 建表结果: { 扩展已加载 } };
}

export function 读取索引状态(db: DatabaseSync, 键: string): string | undefined {
  const 行 = db.prepare('SELECT 值 FROM 索引状态 WHERE 键 = ?').get(键);
  return 行 === undefined ? undefined : String(行['值']);
}

export function 写入索引状态(db: DatabaseSync, 键: string, 值: string): void {
  db.prepare(
    'INSERT INTO 索引状态(键, 值) VALUES (?, ?) ON CONFLICT(键) DO UPDATE SET 值 = excluded.值',
  ).run(键, 值);
}

export function 读取文件记录(
  db: DatabaseSync,
): Map<string, { 修改时间毫秒: number; 大小: number }> {
  const 结果 = new Map<string, { 修改时间毫秒: number; 大小: number }>();
  for (const 行 of db.prepare('SELECT 路径, 修改时间毫秒, 大小 FROM 文件').all()) {
    结果.set(String(行['路径']), {
      修改时间毫秒: Number(行['修改时间毫秒']),
      大小: Number(行['大小']),
    });
  }
  return 结果;
}

export function 删除文件索引(db: DatabaseSync, 路径: string): void {
  const 行号表 = db.prepare('SELECT rowid FROM 块 WHERE 文件路径 = ?').all(路径);
  const 删除语句 = db.prepare('DELETE FROM 块 WHERE rowid = ?');
  for (const 行 of 行号表) 删除语句.run(行.rowid);
  db.prepare('DELETE FROM 文件 WHERE 路径 = ?').run(路径);
}

export function 清空索引(db: DatabaseSync): void {
  db.exec('DELETE FROM 块');
  db.exec('DELETE FROM 文件');
  db.exec('DELETE FROM 索引状态');
}

const 写入块语句 = [
  'INSERT INTO 块(块标识, 文件路径, 相对路径, 范围, 标题, 标题层级, 标题路径,',
  '  起始行, 结束行, 内容, 修改时间毫秒, 修改时间, 文件大小)',
  'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
].join('\n');

export function 写入块索引(db: DatabaseSync, 行: 索引行): void {
  db.prepare(写入块语句).run(
    行.块标识,
    行.文件路径,
    行.相对路径,
    行.范围,
    行.标题,
    行.标题层级,
    行.标题路径,
    行.起始行,
    行.结束行,
    行.内容,
    行.修改时间毫秒,
    行.修改时间,
    行.文件大小,
  );
}

export function 统计块数(db: DatabaseSync): number {
  const 行 = db.prepare('SELECT count(*) AS 数量 FROM 块').get();
  return 行 === undefined ? 0 : Number(行['数量']);
}

export function 统计文件数(db: DatabaseSync): number {
  const 行 = db.prepare('SELECT count(*) AS 数量 FROM 文件').get();
  return 行 === undefined ? 0 : Number(行['数量']);
}

const 查询块语句 = [
  'SELECT 块标识, 文件路径, 相对路径, 范围, 标题, 标题层级, 标题路径,',
  '  起始行, 结束行, 内容, 修改时间毫秒, 修改时间, 文件大小,',
  '  bm25(块) AS 分值',
  'FROM 块 WHERE 块 MATCH ? ORDER BY 分值 LIMIT ?',
].join('\n');

export function 查询关键词(db: DatabaseSync, 查询词: string, 上限 = 20): 索引行[] {
  const 行数组 = db.prepare(查询块语句).all(查询词, 上限 * 5);
  return 排序命中(行数组.map((行) => ({ ...转行(行), 分值: Number(行['分值']) }))).slice(0, 上限);
}

const 模糊查询字段 = [
  '块标识, 文件路径, 相对路径, 范围, 标题, 标题层级, 标题路径,',
  '起始行, 结束行, 内容, 修改时间毫秒, 修改时间, 文件大小, 0 AS 分值',
].join('\n');

export function 搜索块(db: DatabaseSync, 查询词: string, 上限 = 20): 索引行[] {
  const 词表 = 查询词.trim().split(/\s+/u).filter(Boolean);
  if (词表.length === 0) return [];
  const 用模糊 = 词表.some((词) => [...词].length < 3);
  if (用模糊) {
    const 条件 = 词表.map(() => '(标题 LIKE ? OR 内容 LIKE ?)').join(' AND ');
    const 参数: string[] = [];
    for (const 词 of 词表) {
      参数.push('%' + 词 + '%', '%' + 词 + '%');
    }
    const 语句 = 'SELECT ' + 模糊查询字段 + ' FROM 块 WHERE ' + 条件;
    const 行数组 = db.prepare(语句).all(...参数);
    return 排序命中(行数组.map((行) => ({ ...转行(行), 分值: 0 }))).slice(0, 上限);
  }
  return 查询关键词(db, 查询词, 上限);
}

import { readFileSync } from 'node:fs';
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
  // 下面三项写入时自动补齐，沿用旧写法的调用方可以不传。
  相对目录?: string;
  标题路径文本?: string;
  标签?: string;
  // 读取时解出来，供结果输出与筛选使用。
  标签列表?: string[];
}

export interface 筛选条件 {
  目录前缀?: string;
  标题关键词?: string;
  标签名?: string;
}

export interface 建表结果 {
  扩展已加载: boolean;
}

const 新列 = ['相对目录', '标题路径文本', '标签'];

function 规范路径(路径: string): string {
  return 路径.split(String.fromCharCode(92)).join('/');
}

function 解析标签列表(原文: string): string[] {
  try {
    const 值 = JSON.parse(原文);
    if (Array.isArray(值)) return 值.map((项) => String(项));
  } catch {
    // 旧库里没有这一列，或手工写入的不是 JSON，按无标签处理。
  }
  return [];
}

function 转行(记录: Record<string, unknown>): 索引行 {
  const 标签原文 = String(记录['标签'] ?? '[]');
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
    相对目录: String(记录['相对目录'] ?? ''),
    标题路径文本: String(记录['标题路径文本'] ?? 记录['标题路径'] ?? ''),
    标签: 标签原文,
    标签列表: 解析标签列表(标签原文),
  };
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
  '  标题路径文本 UNINDEXED,',
  '  起始行 UNINDEXED,',
  '  结束行 UNINDEXED,',
  '  内容,',
  '  修改时间毫秒 UNINDEXED,',
  '  修改时间 UNINDEXED,',
  '  文件大小 UNINDEXED,',
  '  相对目录 UNINDEXED,',
  '  标签 UNINDEXED,',
  "  tokenize='trigram'",
  ');',
  'CREATE TABLE IF NOT EXISTS 索引状态 (',
  '  键 TEXT PRIMARY KEY,',
  '  值 TEXT NOT NULL',
  ');',
].join('\n');

function 确保新列(db: DatabaseSync): void {
  const 列信息 = db.prepare('PRAGMA table_info(块)').all();
  const 列名 = new Set(列信息.map((列) => String(列['name'])));
  if (新列.every((列) => 列名.has(列))) return;
  // FTS5 虚拟表不能 ALTER 加列，旧表整体重建；清空文件记录让下次增量索引重写全部块。
  db.exec('DROP TABLE 块');
  db.exec(建表语句);
  db.exec('DELETE FROM 文件');
}

export function 打开索引数据库(
  数据库路径: string,
  vec扩展路径?: string,
): { db: DatabaseSync; 建表结果: 建表结果 } {
  const db = new DatabaseSync(数据库路径, { allowExtension: true });
  db.exec('PRAGMA journal_mode = WAL');
  const 扩展已加载 = 安装扩展(db, vec扩展路径);
  db.exec(建表语句);
  确保新列(db);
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
  'INSERT INTO 块(块标识, 文件路径, 相对路径, 范围, 标题, 标题层级, 标题路径, 标题路径文本,',
  '  起始行, 结束行, 内容, 修改时间毫秒, 修改时间, 文件大小, 相对目录, 标签)',
  'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
].join('\n');

const 标签缓存 = new WeakMap<DatabaseSync, Map<string, string>>();

function 解析前置标签(前置: string): string[] {
  const 结果: string[] = [];
  const 行表 = 前置.split(/\r?\n/u);
  for (let 序号 = 0; 序号 < 行表.length; 序号 += 1) {
    const 匹配 = /^\s*tags\s*:\s*(.*)$/iu.exec(行表[序号] ?? '');
    if (匹配 === null) continue;
    const 值 = (匹配[1] ?? '').trim();
    if (值 !== '') {
      const 去括号 = 值.replace(/^\[/u, '').replace(/\]$/u, '');
      for (const 项 of 去括号.split(',')) {
        const 标签 = 项.trim().replace(/^['"]/u, '').replace(/['"]$/u, '');
        if (标签 !== '') 结果.push(标签);
      }
      continue;
    }
    for (let 下一 = 序号 + 1; 下一 < 行表.length; 下一 += 1) {
      const 项匹配 = /^\s+-\s+(.+?)\s*$/u.exec(行表[下一] ?? '');
      if (项匹配 === null) break;
      const 标签 = (项匹配[1] ?? '')
        .trim()
        .replace(/^['"]/u, '')
        .replace(/['"]$/u, '');
      if (标签 !== '') 结果.push(标签);
    }
  }
  return [...new Set(结果)];
}

function 读文件标签(db: DatabaseSync, 文件路径: string): string {
  let 缓存 = 标签缓存.get(db);
  if (缓存 === undefined) {
    缓存 = new Map();
    标签缓存.set(db, 缓存);
  }
  const 已缓存 = 缓存.get(文件路径);
  if (已缓存 !== undefined) return 已缓存;
  let 标签: string[] = [];
  try {
    const 原文 = readFileSync(文件路径, 'utf8').replace(/^\uFEFF/u, '');
    const 匹配 = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(原文);
    if (匹配 !== null) 标签 = 解析前置标签(匹配[1] ?? '');
  } catch {
    标签 = [];
  }
  const 值 = JSON.stringify(标签);
  缓存.set(文件路径, 值);
  return 值;
}

function 取相对目录(相对路径: string): string {
  const 规范 = 规范路径(相对路径);
  const 位置 = 规范.lastIndexOf('/');
  return 位置 < 0 ? '' : 规范.slice(0, 位置);
}

function 取标题路径文本(标题路径: string): string {
  try {
    const 值 = JSON.parse(标题路径);
    if (Array.isArray(值)) return 值.map((项) => String(项)).join(' > ');
  } catch {
    // 不是 JSON 就按纯文本标题路径用。
  }
  return 标题路径;
}

export function 写入块索引(db: DatabaseSync, 行: 索引行): void {
  const 相对目录 = 行.相对目录 ?? 取相对目录(行.相对路径);
  const 标题路径文本 = 行.标题路径文本 ?? 取标题路径文本(行.标题路径);
  const 标签 = 行.标签 ?? 读文件标签(db, 行.文件路径);
  db.prepare(写入块语句).run(
    行.块标识,
    行.文件路径,
    行.相对路径,
    行.范围,
    行.标题,
    行.标题层级,
    行.标题路径,
    标题路径文本,
    行.起始行,
    行.结束行,
    行.内容,
    行.修改时间毫秒,
    行.修改时间,
    行.文件大小,
    相对目录,
    标签,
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
  'SELECT 块标识, 文件路径, 相对路径, 范围, 标题, 标题层级, 标题路径, 标题路径文本,',
  '  起始行, 结束行, 内容, 修改时间毫秒, 修改时间, 文件大小, 相对目录, 标签,',
  '  bm25(块) AS 分值',
  'FROM 块 WHERE 块 MATCH ? ORDER BY 分值',
].join('\n');

function 通过筛选(行: 索引行, 筛选: 筛选条件): boolean {
  if (筛选.目录前缀 !== undefined && 筛选.目录前缀 !== '') {
    const 前缀 = 规范路径(筛选.目录前缀).replace(/\/+$/u, '');
    const 目录 = 规范路径(行.相对目录 ?? '');
    if (前缀 !== '' && !(目录 === 前缀 || 目录.startsWith(前缀 + '/'))) return false;
  }
  if (筛选.标题关键词 !== undefined && 筛选.标题关键词 !== '') {
    if (!(行.标题路径文本 ?? 行.标题路径 ?? '').includes(筛选.标题关键词)) return false;
  }
  if (筛选.标签名 !== undefined && 筛选.标签名 !== '') {
    if (!(行.标签列表 ?? []).includes(筛选.标签名)) return false;
  }
  return true;
}

function 筛选命中(行数组: 索引行[], 筛选: 筛选条件, 上限: number): 索引行[] {
  return 排序命中(行数组.filter((行) => 通过筛选(行, 筛选))).slice(0, 上限);
}

export function 查询关键词(
  db: DatabaseSync,
  查询词: string,
  上限 = 20,
  筛选: 筛选条件 = {},
): 索引行[] {
  const 行数组 = db.prepare(查询块语句).all(查询词);
  return 筛选命中(
    行数组.map((行) => ({ ...转行(行), 分值: Number(行['分值']) })),
    筛选,
    上限,
  );
}

const 模糊查询字段 = [
  '块标识, 文件路径, 相对路径, 范围, 标题, 标题层级, 标题路径, 标题路径文本,',
  '起始行, 结束行, 内容, 修改时间毫秒, 修改时间, 文件大小, 相对目录, 标签, 0 AS 分值',
].join('\n');

export function 搜索块(
  db: DatabaseSync,
  查询词: string,
  上限 = 20,
  筛选: 筛选条件 = {},
): 索引行[] {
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
    return 筛选命中(
      行数组.map((行) => ({ ...转行(行), 分值: 0 })),
      筛选,
      上限,
    );
  }
  return 查询关键词(db, 查询词, 上限, 筛选);
}

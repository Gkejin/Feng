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
  向量表已重建: boolean;
}

// vec0 表的列名走英文：扩展按列名认主键列和向量列。块标识和 FTS5 的块一一对应，
// 段标识是「块标识#段序号」，一个块可能切出多段向量。
// 建表维度只从当前嵌入模型取；这个值仅作老库没有维度元数据时的兜底，不再写死到建表语句。
export const 默认向量维度 = 512;
export const 向量表名 = '块向量';
export const 向量段表名 = '向量段';
export const 向量模型状态键 = '嵌入模型';
export const 向量维度状态键 = '向量维度';
export const 向量重建标记键 = '向量待重建';

export interface 当前向量规格 {
  模型名: string;
  维度: number;
}

// 模型实际输出维度在加载或首次嵌入时登记，开库时据此决定要不要重建 vec0 表。
let 当前向量规格: 当前向量规格 | undefined;

export function 登记当前向量规格(模型名: string, 维度: number): void {
  if (!Number.isInteger(维度) || 维度 <= 0) throw new Error('向量维度要是正整数');
  当前向量规格 = { 模型名, 维度 };
}

export function 取当前向量规格(): 当前向量规格 | undefined {
  return 当前向量规格;
}

export function 清除当前向量规格(): void {
  当前向量规格 = undefined;
}

const 新列 = ['相对目录', '标题路径文本', '标签'];

function 规范路径(路径: string): string {
  return 路径.split(String.fromCharCode(92)).join('/');
}

function 解析标签列表(原文: string): string[] {
  try {
    const 值: unknown = JSON.parse(原文);
    if (Array.isArray(值)) return 值.map((项) => String(项));
  } catch {
    // 旧库里没有这一列，或手工写入的不是 JSON，按无标签处理。
  }
  return [];
}

function 取文本(值: unknown, 兜底: string): string {
  if (typeof 值 === 'string') return 值;
  if (typeof 值 === 'number' || typeof 值 === 'boolean') return String(值);
  return 兜底;
}

function 转行(记录: Record<string, unknown>): 索引行 {
  const 标签原文 = 取文本(记录['标签'], '[]');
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
    相对目录: 取文本(记录['相对目录'], ''),
    标题路径文本: 取文本(记录['标题路径文本'] ?? 记录['标题路径'], ''),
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

// 别的连接正在建索引时（索引那边 BEGIN IMMEDIATE 一直持写锁），开库要等锁而不是立刻抛 SQLITE_BUSY：
// 等满 3 秒还拿不到才算忙，插件搜索不会一碰锁就退回扫文件夹。
const 等锁毫秒 = 3000;

export function 打开索引数据库(
  数据库路径: string,
  vec扩展路径?: string,
): { db: DatabaseSync; 建表结果: 建表结果 } {
  const db = new DatabaseSync(数据库路径, { allowExtension: true });
  try {
    db.exec('PRAGMA busy_timeout = ' + 等锁毫秒);
    db.exec('PRAGMA journal_mode = WAL');
    const 扩展已加载 = 安装扩展(db, vec扩展路径);
    db.exec(建表语句);
    确保新列(db);
    const 向量表已重建 = 扩展已加载 ? 同步向量表(db) : false;
    return { db, 建表结果: { 扩展已加载, 向量表已重建 } };
  } catch (错误) {
    // 建表中途报忙（别的连接持写锁超过等锁时长）时把连接关掉：别把文件句柄和 WAL 读锁漏在进程里，
    // Windows 上漏着会让索引文件删不掉、下一次开库也拿不到干净状态。
    try {
      db.close();
    } catch {
      // 关不掉就交给进程收尾，别盖住真正的报错。
    }
    throw 错误;
  }
}

function 表存在(db: DatabaseSync, 名称: string): boolean {
  return db.prepare('SELECT name FROM sqlite_master WHERE name = ?').get(名称) !== undefined;
}

function 原始读取索引状态(db: DatabaseSync, 键: string): string | undefined {
  const 行 = db.prepare('SELECT 值 FROM 索引状态 WHERE 键 = ?').get(键);
  return 行 === undefined ? undefined : String(行['值']);
}

function 原始写入索引状态(db: DatabaseSync, 键: string, 值: string): void {
  db.prepare(
    'INSERT INTO 索引状态(键, 值) VALUES (?, ?) ON CONFLICT(键) DO UPDATE SET 值 = excluded.值',
  ).run(键, 值);
}

function 校验维度(维度: number): number {
  if (!Number.isInteger(维度) || 维度 <= 0) throw new Error('向量维度要是正整数');
  return 维度;
}

// 老库没有维度元数据时，从 vec0 建表语句里认出 FLOAT[n]，平滑接管旧索引。
function 读取已记录向量维度(db: DatabaseSync): number | undefined {
  const 值 = 原始读取索引状态(db, 向量维度状态键);
  if (值 !== undefined) {
    const 维度 = Number(值);
    if (Number.isInteger(维度) && 维度 > 0) return 维度;
  }
  const 行 = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(向量表名);
  if (行 === undefined) return undefined;
  const 匹配 = /embedding\s+FLOAT\[(\d+)\]/iu.exec(String(行['sql'] ?? ''));
  if (匹配 === null) return undefined;
  const 维度 = Number(匹配[1]);
  return Number.isInteger(维度) && 维度 > 0 ? 维度 : undefined;
}

// 开库时比对元数据里的模型名和维度：任一不同就重建 vec0 表，并标记全部段要重算。
// 标记沿用「换模型」那条路，索引那边不用改也能把全部块重新算一遍。
function 同步向量表(db: DatabaseSync): boolean {
  const 当前 = 当前向量规格;
  const 旧维度 = 读取已记录向量维度(db);
  const 旧模型 = 原始读取索引状态(db, 向量模型状态键);
  const 有表 = 表存在(db, 向量表名);
  const 需重建 =
    当前 !== undefined &&
    (!有表 ||
      旧维度 === undefined ||
      旧模型 === undefined ||
      旧维度 !== 当前.维度 ||
      旧模型 !== 当前.模型名);
  if (需重建 && 当前 !== undefined) {
    db.exec('DROP TABLE IF EXISTS ' + 向量表名);
    db.exec('DROP TABLE IF EXISTS ' + 向量段表名);
    原始写入索引状态(db, 向量模型状态键, 当前.模型名);
    原始写入索引状态(db, 向量维度状态键, String(当前.维度));
    原始写入索引状态(db, 向量重建标记键, '1');
  } else if (当前 !== undefined) {
    if (旧维度 === undefined) 原始写入索引状态(db, 向量维度状态键, String(当前.维度));
    if (旧模型 === undefined) 原始写入索引状态(db, 向量模型状态键, 当前.模型名);
  }
  建向量表(db, 当前?.维度 ?? 旧维度 ?? 默认向量维度);
  return 需重建;
}

// sqlite-vec 装好后才建 vec0 表；没装就整体降级为只按字面找，别让调用方报错。
export function 建向量表(db: DatabaseSync, 维度 = 读取已记录向量维度(db) ?? 默认向量维度): void {
  const 有效维度 = 校验维度(维度);
  db.exec(
    [
      'CREATE VIRTUAL TABLE IF NOT EXISTS ' + 向量表名 + ' USING vec0(',
      '  chunk_id TEXT PRIMARY KEY,',
      '  embedding FLOAT[' + 有效维度 + '] distance_metric=cosine',
      ');',
      'CREATE TABLE IF NOT EXISTS ' + 向量段表名 + ' (',
      '  段标识 TEXT PRIMARY KEY,',
      '  块标识 TEXT NOT NULL,',
      '  哈希 TEXT NOT NULL',
      ');',
      'CREATE INDEX IF NOT EXISTS 向量段_块标识 ON ' + 向量段表名 + ' (块标识);',
    ].join('\n'),
  );
}

export function 清空向量(db: DatabaseSync): void {
  if (表存在(db, 向量表名) && 向量扩展可用(db)) db.exec('DELETE FROM ' + 向量表名);
  if (表存在(db, 向量段表名)) db.exec('DELETE FROM ' + 向量段表名);
}

// 库里已有 vec0 表时，没加载扩展的连接一律不能碰它（会报 no such module: vec0），
// 所以可疑调用前先问一句扩展在不在。
function 向量扩展可用(db: DatabaseSync): boolean {
  try {
    db.prepare('SELECT vec_version() AS 版本').get();
    return true;
  } catch {
    return false;
  }
}

function 分片<T>(项表: T[], 每片: number): T[][] {
  const 结果: T[][] = [];
  for (let 起 = 0; 起 < 项表.length; 起 += 每片) 结果.push(项表.slice(起, 起 + 每片));
  return 结果;
}

function 占位符(个数: number): string {
  return new Array(个数).fill('?').join(', ');
}

function 转向量位(向量: number[] | Float32Array): Uint8Array {
  const 数据 = 向量 instanceof Float32Array ? 向量 : Float32Array.from(向量);
  return new Uint8Array(数据.buffer, 数据.byteOffset, 数据.byteLength);
}

export function 读取索引状态(db: DatabaseSync, 键: string): string | undefined {
  const 值 = 原始读取索引状态(db, 键);
  if (
    键 === 向量模型状态键 &&
    值 !== undefined &&
    原始读取索引状态(db, 向量重建标记键) !== undefined
  ) {
    // 让索引那边把它当成「换模型」，从而走全部重算那条路。
    return 值 + '（待重建）';
  }
  return 值;
}

export function 写入索引状态(db: DatabaseSync, 键: string, 值: string): void {
  原始写入索引状态(db, 键, 值);
  if (键 === 向量模型状态键) {
    db.prepare('DELETE FROM 索引状态 WHERE 键 = ?').run(向量重建标记键);
  }
}

export function 读取文件记录(
  db: DatabaseSync,
): Map<string, { 修改时间毫秒: number; 大小: number; 范围: string; 相对路径: string }> {
  const 结果 = new Map<
    string,
    { 修改时间毫秒: number; 大小: number; 范围: string; 相对路径: string }
  >();
  for (const 行 of db.prepare('SELECT 路径, 修改时间毫秒, 大小, 范围, 相对路径 FROM 文件').all()) {
    结果.set(String(行['路径']), {
      修改时间毫秒: Number(行['修改时间毫秒']),
      大小: Number(行['大小']),
      范围: String(行['范围']),
      相对路径: String(行['相对路径']),
    });
  }
  return 结果;
}

export function 删除文件索引(db: DatabaseSync, 路径: string): void {
  const 行号表 = db.prepare('SELECT rowid, 块标识 FROM 块 WHERE 文件路径 = ?').all(路径);
  const 删除语句 = db.prepare('DELETE FROM 块 WHERE rowid = ?');
  for (const 行 of 行号表) 删除语句.run(Number(行['rowid']));
  删除块向量(
    db,
    行号表.map((行) => String(行['块标识'])),
  );
  db.prepare('DELETE FROM 文件 WHERE 路径 = ?').run(路径);
}

export function 清空索引(db: DatabaseSync): void {
  db.exec('DELETE FROM 块');
  db.exec('DELETE FROM 文件');
  db.exec('DELETE FROM 索引状态');
  清空向量(db);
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
      const 标签 = (项匹配[1] ?? '').trim().replace(/^['"]/u, '').replace(/['"]$/u, '');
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
    const 值: unknown = JSON.parse(标题路径);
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

export function 通过筛选(行: 索引行, 筛选: 筛选条件): boolean {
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

// 用户原话里的 ( ) " * : 等都是 FTS5 的查询运算符，直接塞进 MATCH 会抛 fts5: syntax error；
// 进 MATCH 前把每个词包成 "…"（词里的双引号写成两个），词之间照旧用空格连（FTS5 默认 AND）。
function 拼FTS查询(查询词: string): string {
  return 查询词
    .trim()
    .split(/\s+/u)
    .filter(Boolean)
    .map((词) => '"' + 词.replace(/"/gu, '""') + '"')
    .join(' ');
}

export function 查询关键词(
  db: DatabaseSync,
  查询词: string,
  上限 = 20,
  筛选: 筛选条件 = {},
): 索引行[] {
  const 查询句 = 拼FTS查询(查询词);
  if (查询句 === '') return [];
  const 行数组 = db.prepare(查询块语句).all(查询句);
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

export function 搜索块(db: DatabaseSync, 查询词: string, 上限 = 20, 筛选: 筛选条件 = {}): 索引行[] {
  const 词表 = 查询词.trim().split(/\s+/u).filter(Boolean);
  if (词表.length === 0) return [];
  const 用模糊 = 词表.some((词) => [...词].length < 3);
  if (用模糊) {
    // 用 instr 不用 LIKE：FTS5 的 trigram 分词器会把 LIKE '%词%' 优化成一次索引查找，
    // 词长到三字以上时命中与否取决于索引里的 trigram，语义不再是「包含」。
    const 条件 = 词表.map(() => '(instr(标题, ?) > 0 OR instr(内容, ?) > 0)').join(' AND ');
    const 参数: string[] = [];
    for (const 词 of 词表) {
      参数.push(词, 词);
    }
    const 语句 = 'SELECT ' + 模糊查询字段 + ' FROM 块 WHERE ' + 条件;
    const 行数组 = db.prepare(语句).all(...参数);
    return 筛选命中(
      行数组.map((行) => ({ ...转行(行), 分值: 0 })),
      筛选,
      上限,
    );
  }
  const 精确 = 查询关键词(db, 查询词, 上限, 筛选);
  // trigram 的短语查询要求问句原文在块里连续出现：「派活卡怎么写」这种整句中文问句一条都命不中。
  // 短语一条没有时按二字窗口再找一遍，按窗口稀有度和出现位置（标题、路径）排序。
  return 精确.length > 0 ? 精确 : 搜索问句窗口(db, 查询词, 上限, 筛选);
}

// 文件名或标题含查询词的块，作为 RRF 的第三路：让机制文档这类只靠文件名命中的块不被正文淹没。
export function 搜索文件名标题命中(
  db: DatabaseSync,
  查询词: string,
  上限 = 200,
  筛选: 筛选条件 = {},
): 索引行[] {
  const 词表 = 查询词.trim().split(/\s+/u).filter(Boolean);
  if (词表.length === 0) return [];
  // 相对路径是 UNINDEXED 列：LIKE '%三字以上%' 会被 trigram 优化漏成 0 条（实测路径里有 290 条，
  // LIKE 回 0 条、instr 回 290 条），这一路要按「包含」找，只能用 instr。
  const 条件 = 词表.map(() => '(instr(标题, ?) > 0 OR instr(相对路径, ?) > 0)').join(' AND ');
  const 参数: string[] = [];
  for (const 词 of 词表) {
    参数.push(词, 词);
  }
  const 语句 = 'SELECT ' + 模糊查询字段 + ' FROM 块 WHERE ' + 条件;
  const 行数组 = db.prepare(语句).all(...参数);
  return 筛选命中(
    行数组.map((行) => ({ ...转行(行), 分值: 0 })),
    筛选,
    上限,
  );
}

/** 问句里的套话：拆窗口前先去掉，剩下的才是要在资料里找到的词。 */
// 长的套话排前面：「怎么样」先拆，「怎么」才不会把它拆成半截「样」，
// 问句里的整词（「测试状态」）才留得下来。
const 问句套话 = [
  '怎么样',
  '怎么写',
  '如何',
  '是什么',
  '为什么',
  '哪些',
  '哪个',
  '怎样',
  '怎么',
  '什么',
  '多少',
];
const 问句标点 = /[，。？、！：；,.?!:;]/gu;

/** 问句里的套话：拆窗口前先去掉，剩下的才是要在资料里找到的词。 */
function 清洗问句(查询词: string): string {
  let 文本 = 查询词.replace(问句标点, ' ');
  for (const 套话 of 问句套话) 文本 = 文本.split(套话).join(' ');
  return 文本.trim();
}

/** 整句中文问句拆成二字窗口；单字词保留自身。 */
function 问句窗口(查询词: string): string[] {
  const 干净 = 清洗问句(查询词);
  const 窗口 = new Set<string>();
  for (const 词 of 干净.trim().split(/\s+/u)) {
    const 字 = [...词];
    if (字.length === 0) continue;
    if (字.length === 1) {
      窗口.add(词);
      continue;
    }
    for (let 起 = 0; 起 + 2 <= 字.length; 起 += 1) 窗口.add(字.slice(起, 起 + 2).join(''));
  }
  return [...窗口];
}

/**
 * 字面短语一条都没命中时的兜底：按二字窗口找候选块，再按窗口的稀有度（越少见越重）
 * 和出现位置（标题、相对路径加倍）打分。分数取负存进分值，沿用「分值小的排前面」那套排序。
 */
function 搜索问句窗口(db: DatabaseSync, 查询词: string, 上限: number, 筛选: 筛选条件): 索引行[] {
  const 词表 = 清洗问句(查询词).split(/\s+/u).filter(Boolean);
  const 窗组 = 词表.map(问句窗口);
  // 去掉套话后的第一段是主词（「派活卡怎么写」的「派活卡」）：它命中与否是这次检索的主信号，
  // 后面几段的窗口只作微调。否则拆窗口拆出的伪词（如「活卡」）靠稀有度抢到前面去。
  const 窗口 = [...new Set(窗组.flat())];
  if (窗口.length === 0) return [];
  // 主信号取每个词的第一个二字窗口：「派活卡」只认「派活」，不认拆出来的「活卡」；
  // 否则伪窗口靠稀有度把正文文档挤到后面。各词后面的窗口只用来捞候选。
  const 主窗 = new Set(窗组.flatMap((组) => 组.slice(0, 1)));
  // 问句里整段出现的词（「测试状态」就在问句里）：落在标题或相对路径上是最硬的命中。
  // 问「哪些功能测过了，测试状态怎么样」时，目录名「测试状态」那份要排到只在正文反复出现「测试」的调研记录前面。
  const 整词 = 词表.filter((词) => [...词].length >= 2);
  const 总行 = db.prepare('SELECT count(*) AS 数量 FROM 块').get();
  const 总数 = 总行 === undefined ? 0 : Number(总行['数量']);
  if (总数 === 0) return [];
  const 稀有度 = new Map<string, number>();
  for (const 词 of 窗口) {
    const 行 = db
      .prepare(
        'SELECT count(*) AS 数量 FROM 块 WHERE instr(内容, ?) > 0 OR instr(标题, ?) > 0 OR instr(相对路径, ?) > 0',
      )
      .get(词, 词, 词);
    const 数量 = 行 === undefined ? 0 : Number(行['数量']);
    稀有度.set(词, Math.log(1 + 总数 / Math.max(1, 数量)));
  }
  const 条件 = 窗口
    .map(() => '(instr(内容, ?) > 0 OR instr(标题, ?) > 0 OR instr(相对路径, ?) > 0)')
    .join(' OR ');
  const 参数: string[] = [];
  for (const 词 of 窗口) 参数.push(词, 词, 词);
  const 行数组 = db.prepare('SELECT ' + 模糊查询字段 + ' FROM 块 WHERE ' + 条件).all(...参数);
  const 打分 = 行数组.map((行) => {
    const 记录 = 转行(行);
    let 分 = 0;
    for (const 词 of 窗口) {
      const 在标题 = 记录.标题.includes(词);
      // 路径里落在目录段上（如「方案/派活/任务中心.md」里的「派活」）是最硬的命中：
      // 问句主词当目录名的，正是讲这件事的正文，排到只把词当文件名一部分的调研记录前面。
      const 目录段 = 记录.相对路径
        .split('/')
        .slice(0, -1)
        .some((段) => 段.includes(词));
      const 在路径 = 记录.相对路径.includes(词);
      if (!记录.内容.includes(词) && !在标题 && !在路径) continue;
      // 只算主词那一段的分：后面几段的窗口只用来把候选捞出来，不参与排序，
      // 否则拆窗口拆出的伪词（「派活卡」里的「活卡」）靠稀有度抢在正文文档前面。
      if (!主窗.has(词)) continue;
      // 内容里出现得越多分越高，但封顶：正文讲这件事的文档，主词往往反复出现。
      const 次数 = Math.min(记录.内容.split(词).length - 1, 8);
      const 位置 =
        次数 / 8 + 0.5 * Number(在标题) + 2 * Number(目录段) + (在路径 && !目录段 ? 1 : 0);
      分 += (稀有度.get(词) ?? 0) * 位置;
    }
    // 强信号给足分：窗口分最高约二十，这里每命中一个整词加四十，
    // 标题或路径里有「测试状态」的那份一定排在只是正文重复「测试」的块前面。
    for (const 词 of 整词) {
      if (记录.标题.includes(词) || 记录.相对路径.includes(词)) 分 += 40;
    }
    return { ...记录, 分值: -分 };
  });
  return 筛选命中(打分, 筛选, 上限);
}

export function 按块标识取行(db: DatabaseSync, 标识表: string[], 筛选: 筛选条件 = {}): 索引行[] {
  const 去重 = [...new Set(标识表)];
  if (去重.length === 0) return [];
  const 结果: 索引行[] = [];
  for (const 片 of 分片(去重, 400)) {
    const 语句 = 'SELECT ' + 模糊查询字段 + ' FROM 块 WHERE 块标识 IN (' + 占位符(片.length) + ')';
    for (const 行 of db.prepare(语句).all(...片)) {
      const 记录 = { ...转行(行), 分值: 0 };
      if (通过筛选(记录, 筛选)) 结果.push(记录);
    }
  }
  return 结果;
}

export interface 向量邻居 {
  块标识: string;
  距离: number;
}

// KNN 取最近邻；同一个块切出的多段只留最近的那段。
export function 查询向量邻居(
  db: DatabaseSync,
  向量: number[] | Float32Array,
  上限 = 40,
): 向量邻居[] {
  if (!表存在(db, 向量表名) || !表存在(db, 向量段表名)) return [];
  const 表维度 = 读取已记录向量维度(db);
  if (表维度 !== undefined && 向量.length !== 表维度) return [];
  if (!向量扩展可用(db)) return [];
  const 行表 = db
    .prepare(
      'SELECT chunk_id, distance FROM ' +
        向量表名 +
        ' WHERE embedding MATCH ? ORDER BY distance LIMIT ?',
    )
    .all(转向量位(向量), 上限);
  const 段标识表 = 行表.map((行) => String(行['chunk_id']));
  const 距离表 = new Map<string, number>();
  行表.forEach((行, 序) => {
    const 段标识 = 段标识表[序] ?? '';
    if (段标识 !== '') 距离表.set(段标识, Number(行['distance']));
  });
  const 块表 = new Map<string, string>();
  for (const 片 of 分片(段标识表, 400)) {
    if (片.length === 0) continue;
    const 语句 =
      'SELECT 段标识, 块标识 FROM ' + 向量段表名 + ' WHERE 段标识 IN (' + 占位符(片.length) + ')';
    for (const 行 of db.prepare(语句).all(...片)) {
      块表.set(String(行['段标识']), String(行['块标识']));
    }
  }
  const 结果: 向量邻居[] = [];
  const 见过 = new Set<string>();
  for (const 段标识 of 段标识表) {
    const 块标识 = 块表.get(段标识);
    if (块标识 === undefined || 见过.has(块标识)) continue;
    见过.add(块标识);
    结果.push({ 块标识, 距离: 距离表.get(段标识) ?? 0 });
  }
  return 结果;
}

export function 读取段哈希(db: DatabaseSync): Map<string, string> {
  const 结果 = new Map<string, string>();
  if (!表存在(db, 向量段表名)) return 结果;
  for (const 行 of db.prepare('SELECT 段标识, 哈希 FROM ' + 向量段表名).all()) {
    结果.set(String(行['段标识']), String(行['哈希']));
  }
  return 结果;
}

export function 统计向量段数(db: DatabaseSync): number {
  if (!表存在(db, 向量段表名)) return 0;
  const 行 = db.prepare('SELECT count(*) AS 数量 FROM ' + 向量段表名).get();
  return 行 === undefined ? 0 : Number(行['数量']);
}

export function 写入向量(
  db: DatabaseSync,
  段标识: string,
  块标识: string,
  向量: number[] | Float32Array,
  哈希: string,
): void {
  const 数据 = 向量 instanceof Float32Array ? 向量 : Float32Array.from(向量);
  const 表维度 = 读取已记录向量维度(db) ?? 默认向量维度;
  if (数据.length !== 表维度) {
    throw new Error(
      '向量维度不对：vec0 表按 ' +
        表维度 +
        ' 维建，拿到 ' +
        数据.length +
        ' 维；换模型后要重建向量表',
    );
  }
  // vec0 不支持 UPDATE，改一段就先删再插。
  db.prepare('DELETE FROM ' + 向量表名 + ' WHERE chunk_id = ?').run(段标识);
  db.prepare('INSERT INTO ' + 向量表名 + '(chunk_id, embedding) VALUES (?, ?)').run(
    段标识,
    转向量位(数据),
  );
  db.prepare(
    'INSERT INTO ' +
      向量段表名 +
      '(段标识, 块标识, 哈希) VALUES (?, ?, ?) ' +
      'ON CONFLICT(段标识) DO UPDATE SET 块标识 = excluded.块标识, 哈希 = excluded.哈希',
  ).run(段标识, 块标识, 哈希);
}

export function 删除段标识(db: DatabaseSync, 段标识表: string[]): void {
  if (段标识表.length === 0) return;
  const 有向量表 = 表存在(db, 向量表名) && 向量扩展可用(db);
  for (const 片 of 分片(段标识表, 400)) {
    const 占位 = 占位符(片.length);
    if (有向量表) {
      db.prepare('DELETE FROM ' + 向量表名 + ' WHERE chunk_id IN (' + 占位 + ')').run(...片);
    }
    db.prepare('DELETE FROM ' + 向量段表名 + ' WHERE 段标识 IN (' + 占位 + ')').run(...片);
  }
}

// 删文件或改文件时把它的向量一起清掉，别留孤儿段。
export function 删除块向量(db: DatabaseSync, 块标识表: string[]): void {
  if (块标识表.length === 0) return;
  if (!表存在(db, 向量段表名)) return;
  const 有向量表 = 表存在(db, 向量表名) && 向量扩展可用(db);
  for (const 片 of 分片(块标识表, 400)) {
    const 占位 = 占位符(片.length);
    if (有向量表) {
      const 段标识表 = db
        .prepare('SELECT 段标识 FROM ' + 向量段表名 + ' WHERE 块标识 IN (' + 占位 + ')')
        .all(...片)
        .map((行) => String(行['段标识']));
      for (const 段片 of 分片(段标识表, 400)) {
        db.prepare(
          'DELETE FROM ' + 向量表名 + ' WHERE chunk_id IN (' + 占位符(段片.length) + ')',
        ).run(...段片);
      }
    }
    db.prepare('DELETE FROM ' + 向量段表名 + ' WHERE 块标识 IN (' + 占位 + ')').run(...片);
  }
}

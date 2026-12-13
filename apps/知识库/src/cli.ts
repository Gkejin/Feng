import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { 建立索引 } from './索引.ts';
import { 取最近天数, 读取用量, 汇总用量, 格式化用量 } from './用量.ts';
import { 枚举待索引文件, 路径属于范围, 读取范围配置 } from './范围.ts';
import { 创建默认范围配置, 加用户资料范围 } from './范围默认值.ts';
import { 搜索混合 } from './嵌入.ts';
import { 打开索引数据库, 读取索引状态, 统计块数, 统计文件数 } from './sqlite.ts';
import type { 范围配置, 查询命中 } from './类型.ts';

const 默认配置路径 = resolve(fileURLToPath(new URL('./范围.默认.json', import.meta.url)));
// 索引是能重建的派生品：和插件一样按 FENG_DATA_DIR 指的数据文件夹算，没给时退回开发时仓库的「运行数据」。
const 数据文件夹 = process.env['FENG_DATA_DIR']?.trim();
const 数据根目录 =
  数据文件夹 === undefined || 数据文件夹 === ''
    ? resolve(fileURLToPath(new URL('../../../运行数据/', import.meta.url)))
    : resolve(数据文件夹);
const 默认数据库路径 = join(数据根目录, '缓存', '知识库', 'knowledge.sqlite');
// 资料库调用用量：插件和离线直查都写在数据文件夹的 缓存/日志/资料库调用-<日期>.jsonl。
const 默认日志目录 = join(数据根目录, '缓存', '日志');
// 程序根目录：仓库（打包后是安装目录）的根，默认范围里的 数据/我的、术语表、docs/ 都相对它算。
const 程序根目录 = resolve(fileURLToPath(new URL('../../../', import.meta.url)));

interface 参数表 {
  命令: string;
  配置路径: string;
  数据库路径: string;
  查询词: string | undefined;
  路径: string | undefined;
  起始行: number;
  结束行: number;
  全量: boolean;
  JSON输出: boolean;
  目录前缀: string | undefined;
  标题关键词: string | undefined;
  标签名: string | undefined;
  天数: number;
  日志目录: string;
}

const 命令别名 = new Map<string, string>([
  ['搜', '搜'],
  ['search', '搜'],
  ['读', '读'],
  ['read', '读'],
  ['来源', '来源'],
  ['sources', '来源'],
  ['source', '来源'],
  ['建索引', '建索引'],
  ['index', '建索引'],
  ['build', '建索引'],
  ['状态', '状态'],
  ['status', '状态'],
  ['用量', '用量'],
  ['usage', '用量'],
]);

function 读下一个(参数: string[], 序号: number, 名称: string): string {
  const 值 = 参数[序号 + 1];
  if (值 === undefined || 值.startsWith('--')) throw new Error(名称 + ' 缺少值');
  return 值;
}

export function 读取参数(参数: string[]): 参数表 {
  const 结果: 参数表 = {
    命令: '',
    配置路径: 默认配置路径,
    数据库路径: 默认数据库路径,
    查询词: undefined,
    路径: undefined,
    起始行: 1,
    结束行: Number.MAX_SAFE_INTEGER,
    全量: false,
    JSON输出: false,
    目录前缀: undefined,
    标题关键词: undefined,
    标签名: undefined,
    天数: 7,
    日志目录: 默认日志目录,
  };
  const 位置参数: string[] = [];
  for (let 序号 = 0; 序号 < 参数.length; 序号 += 1) {
    const 当前 = 参数[序号] ?? '';
    if (当前 === '--config' || 当前 === '-c' || 当前 === '--配置') {
      结果.配置路径 = resolve(读下一个(参数, 序号, 当前));
      序号 += 1;
      continue;
    }
    if (当前 === '--db' || 当前 === '--数据库') {
      结果.数据库路径 = resolve(读下一个(参数, 序号, 当前));
      序号 += 1;
      continue;
    }
    if (当前 === '--query' || 当前 === '--查询') {
      结果.查询词 = 读下一个(参数, 序号, 当前);
      序号 += 1;
      continue;
    }
    if (当前 === '--path' || 当前 === '--路径') {
      结果.路径 = 读下一个(参数, 序号, 当前);
      序号 += 1;
      continue;
    }
    if (当前 === '--start' || 当前 === '--起') {
      结果.起始行 = Number(读下一个(参数, 序号, 当前));
      序号 += 1;
      continue;
    }
    if (当前 === '--end' || 当前 === '--止') {
      结果.结束行 = Number(读下一个(参数, 序号, 当前));
      序号 += 1;
      continue;
    }
    if (当前 === '--目录' || 当前 === '--dir') {
      结果.目录前缀 = 读下一个(参数, 序号, 当前);
      序号 += 1;
      continue;
    }
    if (当前 === '--标题' || 当前 === '--heading') {
      结果.标题关键词 = 读下一个(参数, 序号, 当前);
      序号 += 1;
      continue;
    }
    if (当前 === '--标签' || 当前 === '--tag') {
      结果.标签名 = 读下一个(参数, 序号, 当前);
      序号 += 1;
      continue;
    }
    if (当前 === '--full' || 当前 === '--全量') {
      结果.全量 = true;
      continue;
    }
    if (当前 === '--天数' || 当前 === '--days') {
      结果.天数 = Number(读下一个(参数, 序号, 当前));
      序号 += 1;
      continue;
    }
    if (当前 === '--日志目录' || 当前 === '--log-dir') {
      结果.日志目录 = resolve(读下一个(参数, 序号, 当前));
      序号 += 1;
      continue;
    }
    if (当前 === '--json') {
      结果.JSON输出 = true;
      continue;
    }
    if (当前.startsWith('--')) throw new Error('不认识参数：' + 当前);
    if (结果.命令 === '') {
      const 命令 = 命令别名.get(当前);
      if (命令 === undefined) throw new Error('不认识命令：' + 当前);
      结果.命令 = 命令;
    } else {
      位置参数.push(当前);
    }
  }
  if (结果.命令 === '' && 结果.查询词 !== undefined) 结果.命令 = '搜';
  if (结果.命令 === '') throw new Error('缺少命令：搜、读、来源、建索引、状态、用量');
  if (!Number.isInteger(结果.天数) || 结果.天数 < 1) throw new Error('天数要从 1 开始');
  if (结果.命令 === '搜' && 结果.查询词 === undefined && 位置参数.length > 0) {
    结果.查询词 = 位置参数.join(' ');
  }
  if (结果.命令 === '读' && 结果.路径 === undefined && 位置参数.length > 0) {
    结果.路径 = 位置参数[0];
  }
  if (!Number.isInteger(结果.起始行) || 结果.起始行 < 1) throw new Error('起始行要从 1 开始');
  if (!Number.isInteger(结果.结束行) || 结果.结束行 < 1) throw new Error('结束行要从 1 开始');
  return 结果;
}

// 链接（符号链接、目录 junction）会把范围里的路径指到外面：判范围前先把链接解开。
function 真实路径(路径: string): string {
  try {
    return realpathSync(路径);
  } catch {
    return resolve(路径);
  }
}

function 摘要(内容: string): string {
  const 首行 = 内容.split(/\r?\n/u).find((行) => 行.trim() !== '') ?? '';
  const 清理 = 首行
    .replace(/^\s*[#>*-]+\s*/u, '')
    .replace(/\s+/gu, ' ')
    .trim();
  const 字符 = [...清理];
  return 字符.length > 100 ? 字符.slice(0, 100).join('') + '…' : 清理;
}

interface 命中输出 extends 查询命中 {
  目录: string;
  标题路径: string;
  标签: string[];
}

function 输出命中(命中表: 命中输出[], JSON输出: boolean): void {
  if (JSON输出) {
    console.log(JSON.stringify(命中表, null, 2));
    return;
  }
  for (const 命中 of 命中表) {
    console.log(命中.文件路径 + ':' + 命中.起始行 + '\t' + 命中.标题层级 + '\t' + 摘要(命中.内容));
  }
}

function 跑增量(
  数据库路径: string,
  配置: 范围配置,
): { 结果: ReturnType<typeof 建立索引>; 耗时毫秒: number } {
  const 开始 = performance.now();
  const 结果 = 建立索引({ 数据库路径, 配置 });
  return { 结果, 耗时毫秒: Math.round(performance.now() - 开始) };
}

/** 索引库里存着的范围配置；库还没建、读不了或没写过就回 null。 */
function 库里存的范围配置(数据库路径: string): 范围配置 | null {
  if (!existsSync(数据库路径)) return null;
  let 打开的: ReturnType<typeof 打开索引数据库> | undefined;
  try {
    打开的 = 打开索引数据库(数据库路径);
    const 标记 = 读取索引状态(打开的.db, '范围配置');
    if (标记 === undefined || 标记 === '') return null;
    const 配置 = JSON.parse(标记) as Partial<范围配置>;
    return Array.isArray(配置.索引范围) && 配置.索引范围.length > 0 ? (配置 as 范围配置) : null;
  } catch {
    return null;
  } finally {
    打开的?.db.close();
  }
}

export async function 主程序(参数: string[]): Promise<void> {
  const 选项 = 读取参数(参数);
  let 配置 = 读取范围配置(选项.配置路径);
  if (选项.配置路径 === 默认配置路径) {
    // 随包的范围配置里 索引范围 是空数组：这时按程序根目录算默认范围，装好就能用，不用另填配置。
    // 索引库里已写着范围配置（风的资料库插件建过）就照用：命令行和插件各按各的默认范围写，
    // 两边一交替就判成「配置变了」整库重切，一次二三十秒，搜索跟着超时；命令行默认范围
    // 还拼不出用户真正的记忆仓库，会把它从索引里整批删掉（2026-12-08 实测）。
    const 库里的 = 库里存的范围配置(选项.数据库路径);
    if (库里的 !== null) 配置 = 库里的;
    else if (配置.索引范围.length === 0) 配置 = 创建默认范围配置(程序根目录);
    else 加用户资料范围(配置.索引范围);
  }

  if (选项.命令 === '搜') {
    if (选项.查询词 === undefined || 选项.查询词.trim() === '') throw new Error('搜缺少查询词');
    const 增量 = 跑增量(选项.数据库路径, 配置);
    console.error('增量索引耗时(毫秒)：' + 增量.耗时毫秒 + '；未变文件：' + 增量.结果.未变文件数);
    const { db } = 打开索引数据库(选项.数据库路径);
    try {
      const 命中表: 命中输出[] = (
        await 搜索混合(db, {
          查询词: 选项.查询词,
          嵌入函数: undefined,
          上限: 20,
          筛选: {
            目录前缀: 选项.目录前缀,
            标题关键词: 选项.标题关键词,
            标签名: 选项.标签名,
          },
        })
      ).map((行) => ({
        块标识: 行.块标识,
        文件路径: 行.文件路径,
        相对路径: 行.相对路径,
        标题: 行.标题,
        标题层级: 行.标题层级,
        起始行: 行.起始行,
        结束行: 行.结束行,
        内容: 行.内容,
        修改时间: 行.修改时间,
        分值: 行.分值 ?? 0,
        目录: 行.相对目录 ?? '',
        标题路径: 行.标题路径文本 ?? 行.标题路径 ?? '',
        标签: 行.标签列表 ?? [],
        mode: 行.mode,
      }));
      输出命中(命中表, 选项.JSON输出);
    } finally {
      db.close();
    }
    return;
  }

  if (选项.命令 === '读') {
    if (选项.路径 === undefined) throw new Error('读缺少 --路径');
    const 文件路径 = resolve(选项.路径);
    if (!existsSync(文件路径)) throw new Error('文件不存在：' + 文件路径);
    // 按真实路径判范围：范围里的链接指到范围外，解开后就不在范围里了。
    const 真实文件路径 = 真实路径(文件路径);
    const 真实配置: 范围配置 = {
      ...配置,
      索引范围: 配置.索引范围.map((范围) => ({ ...范围, 根目录: 真实路径(范围.根目录) })),
    };
    if (!路径属于范围(真实文件路径, 真实配置)) {
      throw new Error('路径不在配置范围内：' + 文件路径);
    }
    const 行数组 = readFileSync(文件路径, 'utf8').split(/\r?\n/u);
    const 结束行 =
      选项.结束行 === Number.MAX_SAFE_INTEGER
        ? 行数组.length
        : Math.min(选项.结束行, 行数组.length);
    const 行表: { 路径: string; 行号: number; 内容: string }[] = [];
    for (let 行号 = 选项.起始行; 行号 <= 结束行; 行号 += 1) {
      行表.push({ 路径: 文件路径, 行号, 内容: 行数组[行号 - 1] ?? '' });
    }
    if (选项.JSON输出) {
      console.log(JSON.stringify(行表, null, 2));
    } else {
      for (const 行 of 行表) console.log(行.路径 + ':' + 行.行号 + '\t' + 行.内容);
    }
    return;
  }

  if (选项.命令 === '来源') {
    const 计数 = new Map<string, number>();
    for (const 文件 of 枚举待索引文件(配置)) {
      计数.set(文件.范围, (计数.get(文件.范围) ?? 0) + 1);
    }
    const 来源表 = 配置.索引范围.map((范围) => ({
      名称: 范围.名称,
      根目录: 范围.根目录,
      遍历: 范围.遍历,
      文件数: 计数.get(范围.名称) ?? 0,
    }));
    if (选项.JSON输出) {
      console.log(JSON.stringify(来源表, null, 2));
    } else {
      for (const 来源 of 来源表) {
        console.log(来源.名称 + '\t' + 来源.文件数 + '\t' + 来源.遍历 + '\t' + 来源.根目录);
      }
    }
    return;
  }

  if (选项.命令 === '建索引') {
    const 开始 = performance.now();
    const 结果 = 建立索引({
      数据库路径: 选项.数据库路径,
      配置,
      全量: 选项.全量,
    });
    const 耗时毫秒 = Math.round(performance.now() - 开始);
    if (选项.JSON输出) {
      console.log(JSON.stringify({ ...结果, 耗时毫秒, 全量: 选项.全量 }, null, 2));
    } else {
      console.log(
        (选项.全量 ? '全量' : '增量') +
          '索引：扫描 ' +
          结果.扫描文件数 +
          ' 文件，新增 ' +
          结果.新增文件数 +
          '，更新 ' +
          结果.更新文件数 +
          '，未变 ' +
          结果.未变文件数 +
          '，删除 ' +
          结果.删除文件数 +
          '，共 ' +
          结果.索引块数 +
          ' 块，耗时 ' +
          耗时毫秒 +
          ' 毫秒',
      );
    }
    return;
  }

  if (选项.命令 === '用量') {
    // 只读：把最近几天的用量文件按天、按调用方汇总，看资料库在干活里到底用没用上。
    const 条目 = 取最近天数(读取用量(选项.日志目录), 选项.天数, new Date());
    const 汇总 = 汇总用量(条目);
    if (选项.JSON输出) {
      console.log(JSON.stringify(汇总, null, 2));
    } else {
      console.log(格式化用量(汇总));
    }
    return;
  }

  const { db } = 打开索引数据库(选项.数据库路径);
  try {
    const 状态 = {
      数据库: 选项.数据库路径,
      文件数: 统计文件数(db),
      块数: 统计块数(db),
      范围配置: 读取索引状态(db, '范围配置') ?? '',
    };
    if (选项.JSON输出) {
      console.log(JSON.stringify(状态, null, 2));
    } else {
      console.log('数据库：' + 状态.数据库);
      console.log('文件数：' + 状态.文件数);
      console.log('块数：' + 状态.块数);
      console.log('范围配置：' + (状态.范围配置 === '' ? '未建立' : '已建立'));
    }
  } finally {
    db.close();
  }
}

主程序(process.argv.slice(2)).catch((错误: unknown) => {
  console.error(错误 instanceof Error ? 错误.message : String(错误));
  process.exitCode = 1;
});

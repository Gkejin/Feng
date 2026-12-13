/**
 * 资料库调用用量：读风数据文件夹 缓存/日志/资料库调用-<日期>.jsonl（资料库插件和离线直查写的），
 * 按天、按调用方算搜索和读原文各几次、命中率、耗时中位数和 95 分位。
 * 行格式在 plugins/knowledge/server/调用记录.mjs：那边写，这里只读。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 和 plugins/knowledge/server/调用记录.mjs 的 用量文件前缀 同一个名字：那边写，这边按它找文件。 */
export const 用量文件前缀 = '资料库调用-';

export interface 用量条目 {
  时间: string;
  日期: string;
  调用方: string;
  工具: string;
  问题: string;
  命中条数: number;
  耗时毫秒: number;
  模式: string;
  出错: string;
}

export interface 用量汇总行 {
  日期: string;
  调用方: string;
  搜索次数: number;
  读原文次数: number;
  命中次数: number;
  命中率: number | null;
  耗时中位数: number;
  '95 分位': number;
}

function 补零(value: number): string {
  return String(value).padStart(2, '0');
}

/** 本地日期 YYYY-MM-DD，和写日志那边同一个口径。 */
export function 本地日期(date: Date): string {
  return `${date.getFullYear()}-${补零(date.getMonth() + 1)}-${补零(date.getDate())}`;
}

function 文字(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function 整数(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

/** 一行 JSON 换一条用量；坏行、认不出的行交回 null，不让一行坏了整份统计。 */
export function 解析用量行(行: string): 用量条目 | null {
  const 原文 = 行.trim();
  if (原文 === '') return null;
  let 值: unknown;
  try {
    值 = JSON.parse(原文);
  } catch {
    return null;
  }
  if (typeof 值 !== 'object' || 值 === null || Array.isArray(值)) return null;
  const 记录 = 值 as Record<string, unknown>;
  const 时间 = 文字(记录['time']);
  const 日期 = 文字(记录['date']);
  if (日期 === '' && 时间 === '') return null;
  const 调用方 = 文字(记录['caller']);
  return {
    时间: 时间,
    日期: 日期 === '' ? 时间.slice(0, 10) : 日期,
    调用方: 调用方 === '' ? '未知' : 调用方,
    工具: 文字(记录['tool']),
    问题: 文字(记录['question']),
    命中条数: 整数(记录['hits']),
    耗时毫秒: 整数(记录['ms']),
    模式: 文字(记录['mode']),
    出错: 文字(记录['error']),
  };
}

/** 读一个日志目录里所有用量文件；目录不在、文件读不了都当没有。 */
export function 读取用量(目录: string): 用量条目[] {
  if (!existsSync(目录)) return [];
  let 文件表: string[];
  try {
    文件表 = readdirSync(目录);
  } catch {
    return [];
  }
  const 用量文件 = 文件表
    .filter((名字) => 名字.startsWith(用量文件前缀) && 名字.endsWith('.jsonl'))
    .sort();
  const 条目: 用量条目[] = [];
  for (const 名字 of 用量文件) {
    let 文本: string;
    try {
      文本 = readFileSync(join(目录, 名字), 'utf8');
    } catch {
      continue;
    }
    for (const 行 of 文本.split(/\r?\n/u)) {
      const 一条 = 解析用量行(行);
      if (一条 !== null) 条目.push(一条);
    }
  }
  return 条目;
}

/** 最近几天（含今天）：按日期字符串比，天数不是正整数时按 7 天算。 */
export function 取最近天数(条目: 用量条目[], 天数: number, 今天: Date): 用量条目[] {
  const 天 = Number.isInteger(天数) && 天数 > 0 ? 天数 : 7;
  const 起点 = new Date(今天.getFullYear(), 今天.getMonth(), 今天.getDate());
  起点.setDate(起点.getDate() - (天 - 1));
  const 起点日期 = 本地日期(起点);
  return 条目.filter((一条) => 一条.日期 >= 起点日期);
}

/**
 * 分位数：先从小到大排，按最接近的次序取（ceil(p*n)-1）；
 * p=0.5 且个数是偶数时取中间两个的平均，就是通常说的中位数。
 */
export function 分位数(值表: number[], p: number): number {
  if (值表.length === 0) return 0;
  const 排好 = [...值表].sort((左, 右) => 左 - 右);
  if (p <= 0) return 排好[0] ?? 0;
  if (p >= 1) return 排好[排好.length - 1] ?? 0;
  if (p === 0.5 && 排好.length % 2 === 0) {
    const 中 = 排好.length / 2;
    return Math.round(((排好[中 - 1] ?? 0) + (排好[中] ?? 0)) / 2);
  }
  const 序号 = Math.min(排好.length - 1, Math.max(0, Math.ceil(p * 排好.length) - 1));
  return 排好[序号] ?? 0;
}

/** 按天、按调用方汇总：搜了几次、读了几次、命中率（有命中的搜索占多少）、耗时中位数和 95 分位。 */
export function 汇总用量(条目: 用量条目[]): 用量汇总行[] {
  const 分组 = new Map<string, 用量条目[]>();
  for (const 一条 of 条目) {
    const 键 = `${一条.日期}\u0000${一条.调用方}`;
    const 表 = 分组.get(键);
    if (表 === undefined) 分组.set(键, [一条]);
    else 表.push(一条);
  }
  const 行表: 用量汇总行[] = [];
  for (const [键, 表] of 分组) {
    const 分隔 = 键.indexOf('\u0000');
    const 日期 = 键.slice(0, 分隔);
    const 调用方 = 键.slice(分隔 + 1);
    const 搜索 = 表.filter((一条) => 一条.工具 === 'knowledge_search');
    const 读原文 = 表.filter((一条) => 一条.工具 === 'knowledge_read');
    const 命中次数 = 搜索.filter((一条) => 一条.命中条数 > 0).length;
    行表.push({
      日期: 日期,
      调用方: 调用方,
      搜索次数: 搜索.length,
      读原文次数: 读原文.length,
      命中次数: 命中次数,
      命中率: 搜索.length === 0 ? null : Math.round((命中次数 / 搜索.length) * 1000) / 10,
      耗时中位数: 分位数(
        表.map((一条) => 一条.耗时毫秒),
        0.5,
      ),
      '95 分位': 分位数(
        表.map((一条) => 一条.耗时毫秒),
        0.95,
      ),
    });
  }
  行表.sort((左, 右) =>
    左.日期 === 右.日期 ? 左.调用方.localeCompare(右.调用方) : 左.日期.localeCompare(右.日期),
  );
  return 行表;
}

/** 给人看的表：一天一行、一个调用方一行；末尾说一句「在线」是什么意思。 */
export function 格式化用量(行表: 用量汇总行[]): string {
  if (行表.length === 0) return '最近这些天没有资料库调用记录。';
  const 输出 = [['日期', '调用方', '搜索', '读原文', '命中率', '耗时中位数', '95 分位'].join('\t')];
  for (const 一条 of 行表) {
    输出.push(
      [
        一条.日期,
        一条.调用方,
        String(一条.搜索次数),
        String(一条.读原文次数),
        一条.命中率 === null ? '-' : `${一条.命中率}%`,
        `${一条.耗时中位数}ms`,
        `${一条['95 分位']}ms`,
      ].join('\t'),
    );
  }
  if (行表.some((一条) => 一条.调用方 === '在线')) {
    输出.push('说明：在线 = 风开着时经基座管道来的调用，分不出是主助手还是哪位成员。');
  }
  return 输出.join('\n');
}

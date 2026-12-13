/**
 * 资料库调用用量：knowledge_search、knowledge_read 每调一次记一行，
 * 落在风数据目录 缓存/日志/资料库调用-<日期>.jsonl。
 * 在线（插件里）和离线（风没开时的直查）用同一份格式；apps/知识库/src/用量.ts 照这份格式汇总。
 * 这里只拼行、算文件名，不碰文件：写盘交给各边的文件能力，写不进去也不影响搜索。
 */
import { redact } from '@feng/redact';

/** 用量文件名前缀：和 apps/知识库/src/用量.ts 的 用量文件前缀 同一个名字，改一处要两边一起改。 */
export const 用量文件前缀 = '资料库调用-';
/** 问题只记前 80 个字：够看出问的是什么，又不把整段问题抄进日志。 */
export const 问题最多字数 = 80;

function 补零(value) {
  return String(value).padStart(2, '0');
}

/** 本地日期 YYYY-MM-DD：按用户这一天的自然日分文件、分天汇总。 */
export function 本地日期(now = Date.now()) {
  const date = new Date(now);
  return `${date.getFullYear()}-${补零(date.getMonth() + 1)}-${补零(date.getDate())}`;
}

/** 这一天的用量文件名。 */
export function 用量文件名(now = Date.now()) {
  return `${用量文件前缀}${本地日期(now)}.jsonl`;
}

/** 问题前 80 个字：先打码再按字截，不把表情截坏，也不把换行带进一行 JSON。 */
export function 摘要问题(question) {
  const text = redact(typeof question === 'string' ? question : String(question ?? ''))
    .replace(/\s+/gu, ' ')
    .trim();
  const chars = [...text];
  return chars.length > 问题最多字数 ? chars.slice(0, 问题最多字数).join('') : text;
}

function 数(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

/**
 * 一行一条 JSON：时间、调用方（主助手 / 成员编号 / 在线）、工具、问题前 80 个字、
 * 命中条数、耗时毫秒、模式（字面 / 扩词 / 模型超时退回 / 读原文），出错时多一个 error。
 */
export function 造用量行(entry, now = Date.now()) {
  const 出错 = typeof entry?.error === 'string' ? entry.error.trim() : '';
  const caller = typeof entry?.caller === 'string' ? entry.caller.trim() : '';
  return `${JSON.stringify({
    time: new Date(now).toISOString(),
    date: 本地日期(now),
    caller: caller === '' ? '未知' : caller,
    tool: typeof entry?.tool === 'string' ? entry.tool : '',
    question: 摘要问题(entry?.question),
    hits: 数(entry?.hits),
    ms: 数(entry?.ms),
    mode: typeof entry?.mode === 'string' ? entry.mode : '',
    ...(出错 === '' ? {} : { error: redact(出错) }),
  })}\n`;
}

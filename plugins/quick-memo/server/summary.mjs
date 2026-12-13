/**
 * 「随手记」脱敏汇总与任务草稿：选中的几条变成一份能直接发给云端的编号清单。
 * 脱敏只做减法：截图引用、本机路径、私密窗口标题、邮箱、密钥一律去掉或换成中性占位，
 * 正文里别的字原样保留。规则全是纯函数，单测直接引。
 */
import { findSecrets } from '@feng/redact';

/** 任务中心标题上限，和任务中心界面一致。 */
export const TASK_TITLE_MAX = 120;
/** 单条草稿标题取正文第一行的前几个字。 */
const SINGLE_TITLE_MAX = 60;

export const PLACEHOLDER = Object.freeze({
  path: '（本机路径已略去）',
  email: '（邮箱已略去）',
  secret: '（密钥已略去）',
  title: '（窗口标题已略去）',
  imageOnly: '（这条只有截图，已略去）',
});

/** Markdown 图片、HTML 图片标签：整段去掉。 */
const IMAGE_PATTERNS = [/!\[[^\]]*\]\([^)]*\)/gu, /<img\b[^>]*>/giu];
/** 随手记自己的附件引用，和外壳写进条目的相对路径同形。 */
const ATTACHMENT_REF = /附件[\\/][A-Za-z0-9-]{1,64}\.(?:png|jpe?g|webp|gif)/giu;
/** 本机路径：file:// 链接、UNC 共享、盘符路径、家目录路径。 */
const PATH_PATTERNS = [
  /file:\/\/\S+/giu,
  /\\\\[^\s\\/]+[\\/][^\s"'<>|]*/gu,
  /(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s"'<>|]*/gu,
  /(?<![\w/])(?:\/home|\/Users|\/root)(?:\/[^\s"'<>|]*)?/gu,
  /(?<![\w/])~[\\/][^\s"'<>|]*/gu,
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu;
/** 窗口标题短于这个长度不按原文去重：两三个字很可能和正文里的普通词撞上。 */
const TITLE_MATCH_MIN = 4;

function countMatches(text, pattern) {
  return [...text.matchAll(pattern)].length;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * 一段文字脱敏，返回干净的文字和各类去掉了几处。
 * privateTitles 是这条随手记记下的来源窗口标题和程序名：正文里原样出现就换成占位。
 */
export function redactText(text, privateTitles = []) {
  const removed = { images: 0, paths: 0, titles: 0, emails: 0, secrets: 0 };
  let out = typeof text === 'string' ? text : '';
  // 密钥最先查：路径、邮箱的替换会打乱 findSecrets 给的下标。
  const hits = findSecrets(out);
  if (hits.length > 0) {
    let rebuilt = '';
    let cursor = 0;
    for (const hit of hits) {
      if (hit.start < cursor) continue;
      rebuilt += `${out.slice(cursor, hit.start)}${PLACEHOLDER.secret}`;
      cursor = hit.end;
      removed.secrets += 1;
    }
    out = rebuilt + out.slice(cursor);
  }
  for (const pattern of IMAGE_PATTERNS) {
    removed.images += countMatches(out, pattern);
    out = out.replace(pattern, '');
  }
  removed.images += countMatches(out, ATTACHMENT_REF);
  out = out.replace(ATTACHMENT_REF, '');
  for (const pattern of PATH_PATTERNS) {
    removed.paths += countMatches(out, pattern);
    out = out.replace(pattern, PLACEHOLDER.path);
  }
  removed.emails += countMatches(out, EMAIL);
  out = out.replace(EMAIL, PLACEHOLDER.email);
  // 长的先换：程序名常是窗口标题的一截，先换短的会把长标题拆碎。
  const titles = privateTitles
    .filter((title) => typeof title === 'string' && [...title.trim()].length >= TITLE_MATCH_MIN)
    .map((title) => title.trim())
    .sort((a, b) => b.length - a.length);
  for (const title of titles) {
    const pattern = new RegExp(escapeRegExp(title), 'gu');
    removed.titles += countMatches(out, pattern);
    out = out.replace(pattern, PLACEHOLDER.title);
  }
  // 去掉东西后留下的空行、行尾空白收一收。
  out = out
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/u, ''))
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
  return { text: out, removed };
}

function addRemoved(total, part) {
  for (const key of Object.keys(total)) total[key] += part[key];
}

function titlesOf(entry) {
  const source = entry?.source;
  if (source === null || typeof source !== 'object') return [];
  return [source.title, source.app].filter((value) => typeof value === 'string' && value !== '');
}

/**
 * 选中的几条变成编号清单：只有正文和项目标签，时间、来源窗口、截图一概不带。
 * 多行正文续行缩进三格，粘到哪里编号都对得上。
 */
export function buildSummary(entries) {
  const removed = { images: 0, paths: 0, titles: 0, emails: 0, secrets: 0 };
  const lines = [];
  entries.forEach((entry, index) => {
    const titles = titlesOf(entry);
    const body = redactText(entry.text, titles);
    addRemoved(removed, body.removed);
    // 附件本身也算去掉的截图：条目带了几张就记几张。
    removed.images += Array.isArray(entry.attachments) ? entry.attachments.length : 0;
    if (titles.length > 0) removed.titles += 1;
    const project = entry.project === '' ? '' : redactText(entry.project).text;
    const text = body.text === '' ? PLACEHOLDER.imageOnly : body.text;
    const [first, ...rest] = text.split('\n');
    const head = `${String(index + 1)}. ${project === '' ? '' : `【${project}】`}${first}`;
    lines.push(head, ...rest.map((line) => (line === '' ? '' : `   ${line}`)));
  });
  return { text: lines.join('\n'), count: entries.length, removed };
}

function clipChars(value, max) {
  const chars = [...value];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : value;
}

/**
 * 转任务草稿：标题一句话，补充说明是脱敏清单。
 * 单条取正文第一行；多条写「处理 N 条随手记」，都属同一项目时把项目名带上。
 */
export function buildTaskDraft(entries) {
  const summary = buildSummary(entries);
  let title;
  if (entries.length === 1) {
    const firstLine = summary.text.split('\n')[0] ?? '';
    const stripped = firstLine.replace(/^1\.\s*(?:【[^】]*】)?/u, '').trim();
    title = clipChars(stripped === '' ? '处理 1 条随手记' : stripped, SINGLE_TITLE_MAX);
  } else {
    const projects = [...new Set(entries.map((entry) => entry.project))];
    const project = projects.length === 1 && projects[0] !== '' ? redactText(projects[0]).text : '';
    const base = `处理 ${String(entries.length)} 条随手记`;
    title = project === '' ? base : `【${project}】${base}`;
  }
  const goal = `以下来自随手记，已去掉截图、本机路径和窗口标题：\n${summary.text}`;
  return {
    title: clipChars(title, TASK_TITLE_MAX),
    goal,
    text: `${clipChars(title, TASK_TITLE_MAX)}\n\n${goal}`,
    count: summary.count,
    removed: summary.removed,
  };
}

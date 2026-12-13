/**
 * 清理回执：每次真跑（每天自动、设置页手动删、删群会话顺带清）往插件数据目录追加一行 JSON，
 * 只留最近 90 行；服务上的 recentReceipts 读最近几次，让界面能说清上次几点跑的、删了几条、哪条删不掉。
 *
 * 一行只记时刻、触发方式、看了几条、删了几条、按成员分、删不掉的条数和原因摘要，
 * 不记会话编号、路径和对话正文。文件访问走插件入口注入的受控 fs，这一层不碰 node:fs。
 */
import { join } from 'node:path';

/** 服务名：清单 provides 写 receipts，基座拼成 session-cleanup:receipts。 */
export const RECEIPTS_SERVICE_NAME = 'receipts';
export const RECEIPT_FILE_NAME = '清理回执.jsonl';
/** 文件里最多留几行；超出的按时间丢最旧的。 */
export const KEEP_RECEIPT_LINES = 90;
/** 服务读法默认取几次。 */
export const DEFAULT_RECENT_RECEIPT_LIMIT = 5;
/** 触发方式：每天自动跑、设置页手动删、删群会话时顺带清。 */
export const RECEIPT_TRIGGER_AUTO = 'auto';
export const RECEIPT_TRIGGER_MANUAL = 'manual';
export const RECEIPT_TRIGGER_GROUP = 'group';

const TRIGGER_LABEL = {
  [RECEIPT_TRIGGER_AUTO]: '每天自动',
  [RECEIPT_TRIGGER_MANUAL]: '手动清理',
  [RECEIPT_TRIGGER_GROUP]: '删群会话顺带',
};
/** 按成员分的三条路都给齐，没删的写 0。 */
const MEMBER_KEYS = ['feng', 'antigravity', 'marvis'];
/** 一条原因摘要最多留多长、最多列几种，免得成员回的长报错把回执撑大。 */
const REASON_MAX_LENGTH = 80;
const REASON_MAX_KINDS = 5;

function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

/** 给人看的时刻：2026-12-14 10:00:00；时间不对写「时间未知」。 */
export function formatReceiptTime(at) {
  if (!Number.isFinite(at) || at <= 0) return '时间未知';
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '时间未知';
  return [
    date.getFullYear(),
    '-',
    pad(date.getMonth() + 1),
    '-',
    pad(date.getDate()),
    ' ',
    pad(date.getHours()),
    ':',
    pad(date.getMinutes()),
    ':',
    pad(date.getSeconds()),
  ].join('');
}

/** 只认 auto、group 两种，其余（含手动删）按 manual 记。 */
export function normalizeTrigger(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === RECEIPT_TRIGGER_AUTO || text === RECEIPT_TRIGGER_GROUP) return text;
  return RECEIPT_TRIGGER_MANUAL;
}

function countOf(value) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** 原因摘要压成一行、截到 80 字；空原因丢掉。 */
function cleanReason(value) {
  const text = typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
  if (text === '') return '';
  return text.length > REASON_MAX_LENGTH ? text.slice(0, REASON_MAX_LENGTH) + '…' : text;
}

/**
 * 删不掉的原因按条数归并，多的排前面；只留前几种。
 * 两种都收：调用方给的原始原因（一句一条），和已经归并过的 { reason, count }（读回旧行时再归并一遍）。
 */
function reasonSummary(reasons) {
  const counts = new Map();
  for (const raw of Array.isArray(reasons) ? reasons : []) {
    const item = raw !== null && typeof raw === 'object' ? raw : null;
    const reason = cleanReason(item === null ? raw : item['reason']);
    if (reason === '') continue;
    const count = item === null ? 1 : Math.max(1, countOf(item['count']));
    counts.set(reason, (counts.get(reason) ?? 0) + count);
  }
  return [...counts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0))
    .slice(0, REASON_MAX_KINDS);
}

/**
 * 一行回执的定形：写盘和读法都走它，必有的字段每条路都给齐，缺的按 0 或空串。
 * 不认识的字段一律丢掉，会话编号、路径和对话正文进不来。
 */
export function buildCleanupReceipt(receipt) {
  const source = receipt !== null && typeof receipt === 'object' ? receipt : {};
  const at = Number.isFinite(source['at']) ? source['at'] : 0;
  const trigger = normalizeTrigger(source['trigger']);
  const byMember =
    source['deletedByMember'] !== null && typeof source['deletedByMember'] === 'object'
      ? source['deletedByMember']
      : {};
  const deletedByMember = {};
  for (const key of MEMBER_KEYS) deletedByMember[key] = countOf(byMember[key]);
  return {
    version: 1,
    at,
    atText: formatReceiptTime(at),
    trigger,
    triggerText: TRIGGER_LABEL[trigger],
    op: typeof source['op'] === 'string' ? source['op'] : '',
    ok: source['ok'] === true,
    looked: countOf(source['looked']),
    deleted: countOf(source['deleted']),
    deletedByMember,
    notDeleted: countOf(source['notDeleted']),
    notDeletedReasons: reasonSummary(source['notDeletedReasons']),
    reason: cleanReason(source['reason']),
  };
}

function readableFs(fs) {
  return fs !== null && typeof fs === 'object' && typeof fs.readText === 'function';
}

function writableFs(fs) {
  return (
    fs !== null &&
    typeof fs === 'object' &&
    (typeof fs.writeTextAtomic === 'function' || typeof fs.writeText === 'function')
  );
}

/** 文件里的每一行：坏行、空行、不是对象的行都跳过，一条坏行不挡整份回执。 */
function parseReceiptLines(text) {
  const lines = typeof text === 'string' ? text.split(/\r?\n/) : [];
  const rows = [];
  for (const line of lines) {
    if (line.trim() === '') continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    rows.push(buildCleanupReceipt(parsed));
  }
  return rows;
}

async function readReceiptText(fs, path) {
  if (!readableFs(fs)) return '';
  try {
    const text = await fs.readText(path);
    return typeof text === 'string' ? text : '';
  } catch {
    return '';
  }
}

/**
 * 追加一行回执，只留最近 keep 行。
 * 没有插件数据目录或受控写口时如实返回 saved:false，不假装写过；写盘失败也不抛，不挡这次清理。
 */
export async function appendCleanupReceipt({ fs, dataDir, receipt, keep = KEEP_RECEIPT_LINES }) {
  const result = { saved: false, file: null, path: null, lines: 0, dropped: 0, reason: null };
  if (!writableFs(fs) || typeof dataDir !== 'string' || dataDir === '') {
    result.reason = '没有可写的插件数据目录';
    return result;
  }
  const path = join(dataDir, RECEIPT_FILE_NAME);
  const rows = parseReceiptLines(await readReceiptText(fs, path));
  rows.push(buildCleanupReceipt(receipt));
  const limit = Number.isFinite(keep) && keep > 0 ? Math.floor(keep) : KEEP_RECEIPT_LINES;
  const kept = rows.slice(-limit);
  const body = kept.map((row) => JSON.stringify(row)).join('\n') + '\n';
  try {
    if (typeof fs.mkdir === 'function') await fs.mkdir(dataDir, { recursive: true });
    if (typeof fs.writeTextAtomic === 'function') await fs.writeTextAtomic(path, body);
    else await fs.writeText(path, body);
  } catch (error) {
    result.reason = error instanceof Error ? error.message : String(error);
    return result;
  }
  result.saved = true;
  result.file = RECEIPT_FILE_NAME;
  result.path = path;
  result.lines = kept.length;
  result.dropped = rows.length - kept.length;
  return result;
}

/** 取最近几次回执，按时间倒序（最新的在前）；没有插件数据目录、文件坏了都给空数组。 */
export async function readRecentReceipts({ fs, dataDir, limit = DEFAULT_RECENT_RECEIPT_LIMIT }) {
  if (!readableFs(fs) || typeof dataDir !== 'string' || dataDir === '') return [];
  const rows = parseReceiptLines(await readReceiptText(fs, join(dataDir, RECEIPT_FILE_NAME)));
  const max =
    Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : DEFAULT_RECENT_RECEIPT_LIMIT;
  return rows.slice(-max).reverse();
}

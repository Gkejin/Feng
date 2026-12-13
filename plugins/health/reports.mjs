/**
 * 体检报告落盘：每次体检写一份带时刻的 JSON 到插件数据目录（resources.dataDir），只留最近 30 份；
 * 设置页经 health:report 服务的 recentReports 读最近几次，知道上次几点跑的、几项有问题。
 *
 * 文件里只留各项结论和修法，写前统一脱敏：令牌、密钥、邮箱样子的字串一律替换掉，不写进磁盘。
 * 这一层不 import node:fs / child_process，文件访问全部走插件入口注入的受控 fs。
 */
import { join } from 'node:path';

import { STATUS_OK, STATUS_PROBLEM, STATUS_UNKNOWN } from './check.mjs';

export const REPORT_FILE_PREFIX = '体检报告-';
export const REPORT_FILE_SUFFIX = '.json';
/** 磁盘上最多留几份；超出的按时间删最旧的。 */
export const KEEP_REPORT_COUNT = 30;
/** 服务读法默认取几份。 */
export const DEFAULT_RECENT_REPORT_LIMIT = 5;
/** 脱敏后留下的占位话术。 */
export const REDACTED = '（已隐去）';

/** 文件名里的时刻：本地时间，秒后接毫秒，字典序就是时间序。 */
const FILE_PATTERN =
  /^体检报告-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})(?:-(\d+))?\.json$/u;

function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

function textOf(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

/** 文件名里的时刻，本地时间；同一毫秒跑两次时用 duplicate 加序号，不覆盖上一份。 */
export function reportFileName(checkedAt, duplicate = 0) {
  if (!Number.isFinite(checkedAt)) return null;
  const date = new Date(checkedAt);
  if (Number.isNaN(date.getTime())) return null;
  const stamp = [
    date.getFullYear(),
    '-',
    pad(date.getMonth() + 1),
    '-',
    pad(date.getDate()),
    'T',
    pad(date.getHours()),
    '-',
    pad(date.getMinutes()),
    '-',
    pad(date.getSeconds()),
    '-',
    pad(date.getMilliseconds(), 3),
  ].join('');
  const suffix = duplicate > 0 ? '-' + String(duplicate) : '';
  return REPORT_FILE_PREFIX + stamp + suffix + REPORT_FILE_SUFFIX;
}

/** 从报告文件名取回时刻；不是报告文件名返回 null。 */
export function reportTimeOf(name) {
  const match = typeof name === 'string' ? FILE_PATTERN.exec(name) : null;
  if (match === null) return null;
  const time = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
    Number(match[7]),
  ).getTime();
  return Number.isFinite(time) ? time : null;
}

/** 给人看的时刻：2026-12-12 23:23:03。 */
export function formatTimeText(checkedAt) {
  if (!Number.isFinite(checkedAt) || checkedAt <= 0) return '时间未知';
  const date = new Date(checkedAt);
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

/** 令牌、密钥、邮箱的样子；每次调用新建，避免全局正则的 lastIndex 互相影响。 */
function redactPatterns() {
  return [
    /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/gu,
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/gu,
    /\bgithub_pat_[A-Za-z0-9_]{20,}/gu,
    /\bxox[abposr]-[A-Za-z0-9-]{10,}/gu,
    /\bAKIA[0-9A-Z]{16}\b/gu,
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gu,
    /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu,
    /\b(?:token|api[_-]?key|secret|password|passwd|access[_-]?key)\s*[:=]\s*["']?[^\s"',;]{6,}/giu,
    /\b[a-f0-9]{32,}\b/giu,
    /\b[A-Za-z0-9+/]{40,}={0,2}\b/gu,
  ];
}

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu;

/** 一句话里的令牌、密钥、邮箱换成占位话术；其余原样保留。 */
export function redactText(value) {
  if (typeof value !== 'string' || value === '') return value;
  let out = value;
  for (const pattern of redactPatterns()) {
    out = out.replace(pattern, REDACTED);
  }
  return out.replace(EMAIL_PATTERN, REDACTED);
}

/** 递归脱敏：报告里的每个字符串都过一遍，结构原样保留。 */
export function redactValue(value) {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item));
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = redactValue(item);
    }
    return out;
  }
  return value;
}

function statusCounts(rows) {
  const counts = { ok: 0, problem: 0, unknown: 0 };
  for (const row of rows) {
    const status = row?.status;
    if (status === STATUS_PROBLEM) counts.problem += 1;
    else if (status === STATUS_UNKNOWN) counts.unknown += 1;
    else if (status === STATUS_OK) counts.ok += 1;
  }
  return counts;
}

function rowDocument(row) {
  const checks = Array.isArray(row?.checks) ? row.checks : [];
  return {
    id: textOf(row?.id),
    label: textOf(row?.label),
    level: textOf(row?.level),
    status: textOf(row?.status),
    line: textOf(row?.line),
    fix: typeof row?.fix === 'string' ? row.fix : null,
    checks: checks.map((check) => ({
      name: textOf(check?.name),
      status: textOf(check?.status),
      detail: textOf(check?.detail),
      fix: typeof check?.fix === 'string' ? check.fix : null,
    })),
  };
}

/** 落盘的那份内容：各项结论和修法、出问题的行单列一份，方便直接翻文件。 */
export function reportDocument(report) {
  const rows = Array.isArray(report?.rows) ? report.rows : [];
  const skipped = Array.isArray(report?.skipped) ? report.skipped : [];
  const checkedAt = Number.isFinite(report?.checkedAt) ? report.checkedAt : 0;
  const counts = statusCounts(rows);
  const problems = rows
    .filter((row) => row?.status === STATUS_PROBLEM)
    .map((row) => ({
      id: textOf(row?.id),
      label: textOf(row?.label),
      line: textOf(row?.line),
      fix: typeof row?.fix === 'string' ? row.fix : null,
    }));
  return redactValue({
    version: 1,
    checkedAt,
    checkedAtText: formatTimeText(checkedAt),
    durationMs: Number.isFinite(report?.durationMs) ? report.durationMs : 0,
    summary: {
      total: rows.length,
      ok: counts.ok,
      problem: counts.problem,
      unknown: counts.unknown,
    },
    problems,
    rows: rows.map(rowDocument),
    skipped: skipped.map((item) => ({
      id: textOf(item?.id),
      label: textOf(item?.label),
      reason: textOf(item?.reason),
    })),
  });
}

function usableFs(fs) {
  return (
    fs !== null &&
    typeof fs === 'object' &&
    typeof fs.list === 'function' &&
    typeof fs.readText === 'function'
  );
}

function writableFs(fs) {
  return (
    fs !== null &&
    typeof fs === 'object' &&
    (typeof fs.writeTextAtomic === 'function' || typeof fs.writeText === 'function')
  );
}

/** 目录里已有的报告文件，按时间倒序；目录不在、读不了都当没有。 */
async function listReportFiles(fs, dataDir) {
  if (!usableFs(fs) || typeof dataDir !== 'string' || dataDir === '') return [];
  let names;
  try {
    names = await fs.list(dataDir);
  } catch {
    return [];
  }
  const entries = [];
  for (const raw of Array.isArray(names) ? names : []) {
    const name = typeof raw === 'string' ? raw : '';
    const time = reportTimeOf(name);
    if (time === null) continue;
    const match = FILE_PATTERN.exec(name);
    entries.push({
      name,
      time,
      duplicate: match === null || match[8] === undefined ? 0 : Number(match[8]),
    });
  }
  entries.sort((a, b) => {
    if (a.time !== b.time) return b.time - a.time;
    if (a.duplicate !== b.duplicate) return b.duplicate - a.duplicate;
    if (a.name === b.name) return 0;
    return a.name < b.name ? 1 : -1;
  });
  return entries;
}

/** 只留最近 keep 份，超出的按时间删最旧的；返回删掉的文件名。删不掉的留着下次再删。 */
async function trimReports(fs, dataDir, keep) {
  const entries = await listReportFiles(fs, dataDir);
  const limit = Number.isFinite(keep) && keep > 0 ? Math.floor(keep) : KEEP_REPORT_COUNT;
  const removed = [];
  if (typeof fs.remove !== 'function') return removed;
  for (const entry of entries.slice(limit)) {
    try {
      await fs.remove(join(dataDir, entry.name), { recursive: false, force: true });
      removed.push(entry.name);
    } catch {
      // 删不掉不影响本次体检；下次写报告时会再清一遍。
    }
  }
  return removed;
}

/**
 * 写一份报告：文件名带时刻，写完只留最近 keep 份。
 * 没有插件数据目录或受控文件口时如实返回 saved:false，不假装写过；写盘失败也不抛，交给调用方照常交报告。
 */
export async function saveHealthReport({ fs, dataDir, report, keep = KEEP_REPORT_COUNT }) {
  const result = { saved: false, file: null, path: null, removed: [], reason: null };
  if (!writableFs(fs) || typeof dataDir !== 'string' || dataDir === '') {
    result.reason = '没有可写的插件数据目录';
    return result;
  }
  const checkedAt = Number.isFinite(report?.checkedAt) ? report.checkedAt : Date.now();
  let file = reportFileName(checkedAt);
  if (file === null) {
    result.reason = '体检时间不对，算不出文件名';
    return result;
  }
  if (typeof fs.exists === 'function') {
    for (let duplicate = 1; duplicate <= 100; duplicate += 1) {
      const exists = await fs.exists(join(dataDir, file)).catch(() => false);
      if (!exists) break;
      file = reportFileName(checkedAt, duplicate) ?? file;
    }
  }
  const body = JSON.stringify(reportDocument(report), null, 2) + '\n';
  try {
    if (typeof fs.mkdir === 'function') {
      await fs.mkdir(dataDir, { recursive: true });
    }
    if (typeof fs.writeTextAtomic === 'function') {
      await fs.writeTextAtomic(join(dataDir, file), body);
    } else {
      await fs.writeText(join(dataDir, file), body);
    }
  } catch (error) {
    result.reason = error instanceof Error ? error.message : String(error);
    return result;
  }
  result.saved = true;
  result.file = file;
  result.path = join(dataDir, file);
  result.removed = await trimReports(fs, dataDir, keep);
  return result;
}

function problemOf(row) {
  return {
    id: textOf(row?.id),
    label: textOf(row?.label),
    line: textOf(row?.line),
    fix: typeof row?.fix === 'string' ? row.fix : null,
  };
}

/** 一份报告的摘要：给设置页「上次体检：几点、几项有问题」用，也带出出问题的行。 */
export function summarizeSavedReport(document, file) {
  const doc = document !== null && typeof document === 'object' ? document : {};
  const summary = doc.summary !== null && typeof doc.summary === 'object' ? doc.summary : {};
  const count = (value) => (Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
  const rows = Array.isArray(doc.rows) ? doc.rows : [];
  const problems = Array.isArray(doc.problems)
    ? doc.problems.map(problemOf)
    : rows.filter((row) => row?.status === STATUS_PROBLEM).map(problemOf);
  const checkedAt = Number.isFinite(doc.checkedAt) ? doc.checkedAt : (reportTimeOf(file) ?? 0);
  return {
    file,
    checkedAt,
    checkedAtText:
      typeof doc.checkedAtText === 'string' && doc.checkedAtText !== ''
        ? doc.checkedAtText
        : formatTimeText(checkedAt),
    durationMs: Number.isFinite(doc.durationMs) ? doc.durationMs : 0,
    summary: {
      total: count(summary.total),
      ok: count(summary.ok),
      problem: Number.isFinite(summary.problem) ? count(summary.problem) : problems.length,
      unknown: count(summary.unknown),
    },
    problems,
  };
}

/** 取最近几次报告，按时间倒序；没有插件数据目录、文件坏了都跳过，不让读法炸。 */
export async function readRecentReports({ fs, dataDir, limit = DEFAULT_RECENT_REPORT_LIMIT }) {
  const entries = await listReportFiles(fs, dataDir);
  const max = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : DEFAULT_RECENT_REPORT_LIMIT;
  const reports = [];
  for (const entry of entries.slice(0, max)) {
    let parsed;
    try {
      parsed = JSON.parse(await fs.readText(join(dataDir, entry.name)));
    } catch {
      continue;
    }
    if (parsed === null || typeof parsed !== 'object') continue;
    reports.push(summarizeSavedReport(parsed, entry.name));
  }
  return reports;
}

import { readdirSync, rmSync, statSync } from 'node:fs';
import process from 'node:process';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/** 每轮端到端产物的根目录（相对仓库根），与 config/playwright.config.ts 同一处口径。 */
export const OUTPUT_ROOT_REL = '.cache/test-results';
/** reporter 打出的这一行给台账跑和交回直接引用。 */
export const OUTPUT_DIR_MARKER = '[e2e 输出目录]';
/**
 * 测试结果只留最近一次运行的（用户要求省硬盘）：开跑前把这一趟开始以前的轮次目录全清掉。
 * 「这一趟」默认就是这一轮；台账「跑」一趟会分几轮起 Playwright，它在环境变量里写下这一趟的开始时刻，
 * 同一趟里先跑完的几轮留着，好按「这次的输出目录」回看。
 */
export const KEEP_OUTPUT_SINCE_ENV = 'FENG_E2E_KEEP_OUTPUT_SINCE';
const RUN_DIR = /^\d{14}-\d+$/u;

export function outputRootOf(root) {
  return join(resolve(root), OUTPUT_ROOT_REL);
}

function at(value) {
  return String(value).padStart(2, '0');
}

/** 年月日-时分秒-进程号，与配置同一格式。 */
export function e2eOutputDir(root, pid = process.pid, now = new Date()) {
  const stamp = [
    now.getFullYear(),
    at(now.getMonth() + 1),
    at(now.getDate()),
    at(now.getHours()),
    at(now.getMinutes()),
    at(now.getSeconds()),
  ].join('');
  return join(outputRootOf(root), stamp + '-' + pid);
}

/** 只认根目录下直接的一层 <年月日-时分秒>-<进程号>，挡住 .. 和别处的目录。 */
export function isRunDir(root, path) {
  if (!statSync(path).isDirectory()) return false;
  const dir = outputRootOf(root);
  const rel = relative(dir, resolve(path));
  return (
    rel !== '' &&
    !rel.startsWith('..') &&
    !isAbsolute(rel) &&
    !rel.includes('/') &&
    !rel.includes(sep) &&
    RUN_DIR.test(rel)
  );
}

/**
 * 要清的目录名：since 之前的轮次目录，keep（本轮自己的目录名）不清；文件、别处的目录、名字不合规的都不碰。
 */
export function staleOutputDirs(root, since = Date.now(), keep = '') {
  const dir = outputRootOf(root);
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => {
      if (!entry.isDirectory() || !RUN_DIR.test(entry.name) || entry.name === keep) return false;
      const path = join(dir, entry.name);
      if (!isRunDir(root, path)) return false;
      return statSync(path).mtimeMs < since;
    })
    .map((entry) => entry.name)
    .sort();
}

/** 这一趟从什么时候算：台账跑写了就用它，否则就是现在（只留本轮）。 */
export function keepOutputSince(env = process.env, now = Date.now()) {
  const value = Number(env[KEEP_OUTPUT_SINCE_ENV]);
  return Number.isFinite(value) && value > 0 && value <= now ? value : now;
}

/** 全局准备里调用：删前再确认在根底下，删不掉的下一轮再收。 */
export function sweepStaleOutputDirs(root, since = Date.now(), keep = '') {
  const removed = [];
  for (const name of staleOutputDirs(root, since, keep)) {
    const path = join(outputRootOf(root), name);
    if (!isRunDir(root, path)) continue;
    try {
      rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      removed.push(name);
    } catch {
      /* 还被占着就下一轮再收 */
    }
  }
  return removed;
}

/** reporter 输出里认本轮真实目录；没打过返回空串。 */
export function outputDirFromLog(text) {
  const lines = String(text ?? '')
    .replace(/\r/g, '')
    .split('\n');
  for (const line of lines) {
    const at = line.indexOf(OUTPUT_DIR_MARKER);
    if (at >= 0) return line.slice(at + OUTPUT_DIR_MARKER.length).trim();
  }
  return '';
}

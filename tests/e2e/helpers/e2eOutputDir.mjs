import { readdirSync, rmSync, statSync } from 'node:fs';
import process from 'node:process';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/** 每轮端到端产物的根目录（相对仓库根），与 config/playwright.config.ts 同一处口径。 */
export const OUTPUT_ROOT_REL = '.cache/test-results';
/** reporter 打出的这一行给台账跑和交回直接引用。 */
export const OUTPUT_DIR_MARKER = '[e2e 输出目录]';
/** 只清三天前的：刚跑完的、正在写的都留着。 */
export const STALE_OUTPUT_MS = 3 * 24 * 60 * 60 * 1000;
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

/** 要清的目录名：文件、别处的目录、名字不合规的都不碰。 */
export function staleOutputDirs(root, now = Date.now()) {
  const dir = outputRootOf(root);
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const before = now - STALE_OUTPUT_MS;
  return entries
    .filter((entry) => {
      if (!entry.isDirectory() || !RUN_DIR.test(entry.name)) return false;
      const path = join(dir, entry.name);
      if (!isRunDir(root, path)) return false;
      return statSync(path).mtimeMs < before;
    })
    .map((entry) => entry.name)
    .sort();
}

/** 全局准备里调用：删前再确认在根底下，删不掉的下一轮再收。 */
export function sweepStaleOutputDirs(root, now = Date.now()) {
  const removed = [];
  for (const name of staleOutputDirs(root, now)) {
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

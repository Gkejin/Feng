/* global process, Buffer */
/**
 * Codex 的会话记录清理：群会话彻底删掉后，把 Codex 为「这次会话的工作目录」存的那份对话记录一起删。
 *
 * 记录在哪（官方 rollout 布局）：<家目录>/.codex/sessions/<年>/<月>/<日>/rollout-<时间>-<编号>.jsonl，
 * 每份第一行是 {"type":"session_meta","payload":{"cwd":...}}，cwd 就是这次会话的工作目录。
 * 只删 cwd 正好等于会话文件夹的那份；用户自己开的项目、工作副本的记录一律留着。
 * 会话目录算不出、跑出 .codex/sessions 外面，一律不删，只记一条日志。
 */
import { open, readdir, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

export const CODEX_SESSIONS_DIR = 'sessions';
/** 只读每份记录开头这么多字节找 cwd。 */
const HEAD_BYTES = 64 * 1024;
/** 年/月/日三层加一层余量。 */
const MAX_DEPTH = 5;

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** 两个路径是不是同一个目录：分隔符和结尾斜杠不计，Windows 上不分大小写。 */
export function samePath(left, right) {
  const normalize = (value) =>
    String(value ?? '')
      .replace(/[\\/]+/g, '/')
      .replace(/\/+$/u, '');
  const a = normalize(left);
  const b = normalize(right);
  if (a === '' || b === '') return false;
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** child 是不是 parent 里面的一层（不含 parent 自己）。 */
export function isInsideDir(parent, child) {
  const base = resolve(parent);
  const target = resolve(child);
  const prefix = base.endsWith(sep) ? base : base + sep;
  return target !== base && target.startsWith(prefix);
}

/** 读文件开头一段：第一行就够判断，不整份读。 */
export async function readHead(file, bytes = HEAD_BYTES) {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

/** 一份 codex rollout 记录里写的工作目录：session_meta 的 payload.cwd。 */
export function codexCwdOfRecord(text) {
  const line = String(text ?? '')
    .split(/\r?\n/u)
    .find((item) => item.trim() !== '');
  if (line === undefined) return '';
  try {
    const parsed = JSON.parse(line);
    const payload = parsed?.payload;
    if (typeof payload?.cwd === 'string') return payload.cwd;
    if (typeof parsed?.cwd === 'string') return parsed.cwd;
  } catch {
    return '';
  }
  return '';
}

/** 列出 root 下所有 .jsonl（按年/月/日分目录）。 */
async function listRollouts(root) {
  const found = [];
  async function walk(dir, depth) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH) await walk(path, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        found.push(path);
      }
    }
  }
  await walk(root, 0);
  return found;
}

/**
 * 删掉工作目录正好是 sessionDir 的 codex 记录，返回删了哪些、留了几份。
 * 只碰 <home>/.codex/sessions 下面。
 */
export async function removeCodexSessionRecords(options = {}) {
  const home = typeof options.home === 'string' ? options.home.trim() : '';
  const sessionDir = typeof options.sessionDir === 'string' ? options.sessionDir.trim() : '';
  const log = typeof options.log === 'function' ? options.log : () => {};
  const result = { removed: [], kept: 0, skipped: '' };
  if (home === '' || sessionDir === '') return result;

  const sessionsDir = join(home, '.codex', CODEX_SESSIONS_DIR);
  if (!isInsideDir(join(home, '.codex'), sessionsDir)) {
    log('warn', `Codex 记录目录算出来不在 .codex 下，没删：${sessionsDir}`);
    result.skipped = 'outside-codex';
    return result;
  }

  for (const file of await listRollouts(sessionsDir)) {
    if (!isInsideDir(sessionsDir, file)) {
      result.kept += 1;
      continue;
    }
    let cwd = '';
    try {
      cwd = codexCwdOfRecord(await readHead(file));
    } catch (error) {
      log('warn', `Codex 记录读不出工作目录，当作不是这次会话的：${file}（${messageOf(error)}）`);
    }
    if (!samePath(cwd, sessionDir)) {
      result.kept += 1;
      continue;
    }
    try {
      await rm(file, { force: true });
      result.removed.push(file);
    } catch (error) {
      log('warn', `Codex 记录没删掉：${file}（${messageOf(error)}）`);
    }
  }
  return result;
}

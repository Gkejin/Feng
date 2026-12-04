/* global process */
/**
 * Antigravity 命令行的会话记录清理：群会话彻底删掉后，把 Antigravity 为「这次会话的工作目录」存的对话记录一起删。
 *
 * 记录在哪（本机实测 2026-12-05）：<家目录>/.gemini/antigravity-cli/ 下
 *   history.jsonl              每行一次输入，带 workspace（工作目录），有的还带 conversationId
 *   conversations/<对话编号>.db 一段对话一个库（还有 -wal/-shm）
 *   brain/<对话编号>/           这段对话的脑内记录
 * 它不按项目分目录，只按对话分；所以这里不按目录名反推，而是读 history.jsonl 里每条记录自己写的 workspace：
 * 只有 workspace 正好等于这次会话文件夹的对话才删，用户自己开的项目（workspace 是项目目录）一律留着。
 * 对话编号要过格式校验、算出来的路径要落在 .gemini/antigravity-cli 下，否则不删并记一条日志。
 * history.jsonl 本身是用户的历史输入记录，只读不写。
 */
import { readFile, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

export const ANTIGRAVITY_CLI_DIR = 'antigravity-cli';
/** 对话编号的样子：字母数字和短横。 */
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/u;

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

/** history.jsonl 里 workspace 正好是 sessionDir 的对话编号。 */
export function antigravityConversationIds(text, sessionDir) {
  const ids = new Set();
  for (const line of String(text ?? '').split(/\r?\n/u)) {
    if (line.trim() === '') continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue;
    const id = parsed.conversationId;
    if (typeof id !== 'string' || !CONVERSATION_ID.test(id)) continue;
    if (samePath(parsed.workspace, sessionDir)) ids.add(id);
  }
  return [...ids];
}

/**
 * 删掉 workspace 正好是 sessionDir 的 Antigravity 对话记录，返回删了哪些、跳过哪个。
 * 只碰 <home>/.gemini/antigravity-cli 下的 conversations/<编号>.db 和 brain/<编号>。
 */
export async function removeAntigravitySessionRecords(options = {}) {
  const home = typeof options.home === 'string' ? options.home.trim() : '';
  const sessionDir = typeof options.sessionDir === 'string' ? options.sessionDir.trim() : '';
  const log = typeof options.log === 'function' ? options.log : () => {};
  const result = { removed: [], skipped: [] };
  if (home === '' || sessionDir === '') return result;

  const cliDir = join(home, '.gemini', ANTIGRAVITY_CLI_DIR);
  if (!isInsideDir(join(home, '.gemini'), cliDir)) {
    log('warn', `Antigravity 记录目录算出来不在 .gemini 下，没删：${cliDir}`);
    result.skipped.push(cliDir);
    return result;
  }

  let history;
  try {
    history = await readFile(join(cliDir, 'history.jsonl'), 'utf8');
  } catch {
    // 没跑过命令行、没有这份历史：这个会话没留记录。
    return result;
  }

  for (const id of antigravityConversationIds(history, sessionDir)) {
    const targets = [
      join(cliDir, 'conversations', `${id}.db`),
      join(cliDir, 'conversations', `${id}.db-wal`),
      join(cliDir, 'conversations', `${id}.db-shm`),
      join(cliDir, 'brain', id),
    ];
    for (const target of targets) {
      // 兜底：编号过不了校验、路径跑出 antigravity-cli 目录的，一律不删。
      if (!isInsideDir(cliDir, target)) {
        log('warn', `Antigravity 记录路径算出来不在 antigravity-cli 下，没删：${target}`);
        result.skipped.push(target);
        continue;
      }
      try {
        await rm(target, { recursive: true, force: true });
        result.removed.push(target);
      } catch (error) {
        log('warn', `Antigravity 记录没删掉：${target}（${messageOf(error)}）`);
      }
    }
  }
  return result;
}

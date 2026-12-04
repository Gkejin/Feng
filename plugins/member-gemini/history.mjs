/* global process */
/**
 * Gemini 命令行的会话记录清理：群会话彻底删掉后，把 Gemini 为「这次会话的工作目录」存的那份对话记录一起删。
 *
 * 记录在哪：Gemini 命令行按「工作目录的 sha256 前 16 位」给每个项目一个目录——
 *   <家目录>/.gemini/tmp/<哈希>/chats/…      对话正文
 *   <家目录>/.gemini/history/<哈希>/.project_root  这个哈希对应哪个工作目录
 * 哈希能从会话文件夹算出来（这正是本模块要删的那一份），所以先按会话文件夹重算一遍，
 * 算出来的目录必须正好在 .gemini/tmp 或 .gemini/history 下一层；
 * history/<哈希> 里有 .project_root 时，还必须写着同一个工作目录，对不上就不删，只记一条日志。
 * 用户自己开的项目哈希不一样，不会被碰到。
 */
import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

export const GEMINI_HOME_DIR = '.gemini';

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** 工作目录 → Gemini 的项目哈希：sha256(工作目录) 前 16 位十六进制。 */
export function geminiProjectHash(cwd) {
  return createHash('sha256')
    .update(String(cwd ?? ''), 'utf8')
    .digest('hex')
    .slice(0, 16);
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

/** .project_root 里写的工作目录；文件不在或是空的就返回空串。 */
async function projectRootOf(dir) {
  try {
    return (await readFile(join(dir, '.project_root'), 'utf8')).trim();
  } catch {
    return '';
  }
}

/**
 * 删掉工作目录正好是 sessionDir 的 Gemini 记录，返回删了哪些、跳过哪个。
 * 只碰 <home>/.gemini/tmp/<哈希> 和 <home>/.gemini/history/<哈希>。
 */
export async function removeGeminiSessionRecords(options = {}) {
  const home = typeof options.home === 'string' ? options.home.trim() : '';
  const sessionDir = typeof options.sessionDir === 'string' ? options.sessionDir.trim() : '';
  const log = typeof options.log === 'function' ? options.log : () => {};
  const result = { removed: [], skipped: [] };
  if (home === '' || sessionDir === '') return result;

  const hash = geminiProjectHash(sessionDir);
  const homeRoot = join(home, GEMINI_HOME_DIR);
  for (const kind of ['tmp', 'history']) {
    const kindDir = join(homeRoot, kind);
    const target = join(kindDir, hash);
    // 兜底：名字必须由会话文件夹算出来，且正好落在 .gemini/<kind> 下一层。
    if (hash === '' || /[\\/]/u.test(hash) || !isInsideDir(kindDir, target)) {
      log('warn', `Gemini 记录目录算出来不在 .gemini/${kind} 下，没删：${target}`);
      result.skipped.push(target);
      continue;
    }
    if (kind === 'history') {
      const root = await projectRootOf(target);
      if (root !== '' && !samePath(root, sessionDir)) {
        // 哈希对不上（不同版本算法或手工改过）：宁可不删。
        log('warn', `Gemini 记录对不上工作目录（写着 ${root}），没删：${target}`);
        result.skipped.push(target);
        continue;
      }
    }
    try {
      await rm(target, { recursive: true, force: true });
      result.removed.push(target);
    } catch (error) {
      log('warn', `Gemini 记录没删掉：${target}（${messageOf(error)}）`);
    }
  }
  return result;
}

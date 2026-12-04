/* global process, Buffer */
/**
 * Claude Code 的会话记录清理：群会话彻底删掉后，把 Claude 为「这次会话的工作目录」存的那份对话记录一起删。
 *
 * 记录在哪（本机实测 2026-12-05）：<家目录>/.claude/projects/<工作目录转写名>/<随机 UUID>.jsonl
 * 转写规则：字母和数字原样留，其余每个字符都换成一个 '-'。
 *   D:\workspace\demo  →  D--workspace-demo
 *   （':' 换一个 '-'，'\\' 换一个 '-'，汉字、空格等其他字符也各换一个 '-'）
 * 转写会把不同目录压成同一个名字，所以删之前还要读每份记录里写的 cwd：
 * 只删 cwd 正好等于这次会话文件夹的那份，别的工作目录（用户自己开的项目、工作副本）一律留着。
 * 算出来的目录不在 .claude/projects 下、名字不是从会话文件夹转写出来的，一律不删，只记一条日志。
 */
import { open, readdir, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

export const CLAUDE_PROJECTS_DIR = 'projects';
/** 只读每份记录开头这么多字节找 cwd：claude 的 cwd 写在开头几行里，整份可能几百兆。 */
const HEAD_BYTES = 256 * 1024;

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** 工作目录 → claude 的项目目录名：字母数字原样留，其余每个字符换一个 '-'。 */
export function claudeProjectDirName(cwd) {
  return String(cwd ?? '').replace(/[^a-zA-Z0-9]/g, '-');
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

/** 读文件开头一段：找 cwd 够用，不用把几百兆整份读进来。 */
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

/** 一份 claude 记录里写的 cwd；开头几行都没有就是空串。 */
export function firstCwd(text) {
  for (const line of String(text ?? '').split(/\r?\n/u)) {
    if (!line.includes('"cwd"')) continue;
    try {
      const parsed = JSON.parse(line);
      if (typeof parsed?.cwd === 'string') return parsed.cwd;
    } catch {
      // 半截行、非 JSON 行跳过。
    }
  }
  return '';
}

/**
 * 删掉工作目录正好是 sessionDir 的 claude 记录，返回删了哪些、留了几份。
 * 只碰 <home>/.claude/projects 下按会话文件夹转写出来的那一层。
 */
export async function removeClaudeSessionRecords(options = {}) {
  const home = typeof options.home === 'string' ? options.home.trim() : '';
  const sessionDir = typeof options.sessionDir === 'string' ? options.sessionDir.trim() : '';
  const log = typeof options.log === 'function' ? options.log : () => {};
  const result = { removed: [], kept: 0, skipped: '' };
  if (home === '' || sessionDir === '') return result;

  const projectsDir = join(home, '.claude', CLAUDE_PROJECTS_DIR);
  const name = claudeProjectDirName(sessionDir);
  const target = join(projectsDir, name);
  // 兜底：名字必须是转写出来的、且正好落在 projects 下一层；算不对就不删。
  if (name === '' || /[\\/]/u.test(name) || !isInsideDir(projectsDir, target)) {
    log('warn', `Claude 记录目录算出来不在 .claude/projects 下，没删：${target}`);
    result.skipped = 'outside-projects';
    return result;
  }

  let entries;
  try {
    entries = await readdir(target, { withFileTypes: true });
  } catch {
    // 这个会话没在 claude 里留记录。
    return result;
  }

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) {
      result.kept += 1;
      continue;
    }
    const file = join(target, entry.name);
    let cwd = '';
    try {
      cwd = firstCwd(await readHead(file));
    } catch (error) {
      log('warn', `Claude 记录读不出 cwd，当作不是这次会话的：${file}（${messageOf(error)}）`);
    }
    if (!samePath(cwd, sessionDir)) {
      // 同名目录里别的会话（转写撞名）或用户自己的记录：不碰。
      result.kept += 1;
      continue;
    }
    try {
      await rm(file, { force: true });
      result.removed.push(file);
    } catch (error) {
      log('warn', `Claude 记录没删掉：${file}（${messageOf(error)}）`);
    }
  }

  if (result.removed.length > 0) {
    try {
      if ((await readdir(target)).length === 0) await rm(target, { recursive: true, force: true });
    } catch {
      // 目录已经被删掉或删不动：记录本身已经清了，不再纠缠。
    }
  }
  return result;
}

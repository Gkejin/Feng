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
import { access, readFile, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

export const ANTIGRAVITY_CLI_DIR = 'antigravity-cli';
/** 对话编号的样子：字母数字和短横。 */
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/u;
/** Antigravity 自带清理命令的等待时间，和会话清理脚本同一口径。 */
const AGY_CLEAN_TIMEOUT_MS = 120_000;

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
    log('warn', 'Antigravity 记录目录算出来不在 .gemini 下，没删：' + cliDir);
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
      join(cliDir, 'conversations', id + '.db'),
      join(cliDir, 'conversations', id + '.db-wal'),
      join(cliDir, 'conversations', id + '.db-shm'),
      join(cliDir, 'brain', id),
    ];
    for (const target of targets) {
      // 兜底：编号过不了校验、路径跑出 antigravity-cli 目录的，一律不删。
      if (!isInsideDir(cliDir, target)) {
        log('warn', 'Antigravity 记录路径算出来不在 antigravity-cli 下，没删：' + target);
        result.skipped.push(target);
        continue;
      }
      try {
        await rm(target, { recursive: true, force: true });
        result.removed.push(target);
      } catch (error) {
        log('warn', 'Antigravity 记录没删掉：' + target + '（' + messageOf(error) + '）');
      }
    }
  }
  return result;
}

/** 宿主给的受限文件能力；单测传假的，不碰真家目录和回收站。 */
function fileOpsOf(fs) {
  const cap = isRecord(fs) ? fs : null;
  return {
    async readText(path) {
      if (cap !== null && typeof cap.readText === 'function') return cap.readText(path);
      return readFile(path, 'utf8');
    },
    async exists(path) {
      if (cap !== null && typeof cap.exists === 'function') return cap.exists(path);
      try {
        await access(path);
        return true;
      } catch {
        return false;
      }
    },
    async remove(path) {
      if (cap !== null && typeof cap.remove === 'function') {
        return cap.remove(path, { recursive: true, force: true });
      }
      await rm(path, { recursive: true, force: true });
    },
    async trash(path) {
      if (cap !== null && typeof cap.trash === 'function') return cap.trash(path);
      throw new Error('没有可用的回收站文件能力');
    },
  };
}

/** agy 命令行在哪：先看环境变量，再看 %LOCALAPPDATA%/agy/bin/agy.exe。 */
async function agyExecutable(env) {
  const fromEnv = typeof env?.PAI_CLEAN_AGY === 'string' ? env.PAI_CLEAN_AGY.trim() : '';
  if (fromEnv !== '') return fromEnv;
  const local = typeof env?.LOCALAPPDATA === 'string' ? env.LOCALAPPDATA.trim() : '';
  if (local === '') return '';
  const exe = join(local, 'agy', 'bin', 'agy.exe');
  // agy 装在插件 scope 外，探测它不能用受限 fs；只读一个可执行文件在不在。
  try {
    await access(exe);
    return exe;
  } catch {
    return '';
  }
}

/** 一批对话号交给 Antigravity 自带的 clean 命令；脚本指过来的是 .js 时用当前 Node 起。 */
async function runAgyClean(ids, options) {
  const { agy, env, runAgy } = options;
  if (typeof runAgy !== 'function') {
    return { ok: false, reason: '缺少受控命令执行接口 resources.exec' };
  }
  const isScript = /\.(?:c|m)?js$/iu.test(agy);
  const program = isScript && typeof env?.NODE === 'string' && env.NODE !== '' ? env.NODE : agy;
  const args = isScript
    ? [agy, 'conversations', 'clean', '--yes', ...ids]
    : ['conversations', 'clean', '--yes', ...ids];
  try {
    const result = await runAgy(program, args, {
      timeoutMs: AGY_CLEAN_TIMEOUT_MS,
      windowsHide: true,
    });
    if (result?.timedOut === true) return { ok: false, reason: 'Antigravity 命令行清理超时' };
    const code = typeof result?.code === 'number' ? result.code : result?.exitCode;
    if (code !== 0) {
      const detail = String(result?.stderr || result?.stdout || '')
        .trim()
        .slice(0, 300);
      const reason = detail === '' ? '退出码 ' + String(code) : detail;
      return { ok: false, reason: 'Antigravity 命令行清理失败：' + reason };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: messageOf(error) };
  }
}

/** 对话号对应的对话库和思考目录，全部限定在 antigravity-cli 下。 */
function targetsOf(cliDir, id) {
  return [
    join(cliDir, 'conversations', id + '.db'),
    join(cliDir, 'conversations', id + '.db-wal'),
    join(cliDir, 'conversations', id + '.db-shm'),
    join(cliDir, 'brain', id),
  ];
}

/** 没 agy 可用时的退路：照旧直接删对话库和思考目录。 */
async function removeDirectly(cliDir, ids, fs, reason, log) {
  const results = new Map();
  for (const id of ids) {
    const errors = ['已退回直删：' + reason];
    for (const target of targetsOf(cliDir, id)) {
      if (!isInsideDir(cliDir, target)) {
        const message = '记录路径算出来不在 antigravity-cli 下，没删：' + target;
        log('warn', 'Antigravity ' + message);
        errors.push(message);
        continue;
      }
      try {
        await fs.remove(target);
      } catch (error) {
        const message = target + '（' + messageOf(error) + '）';
        log('warn', 'Antigravity 记录没删掉：' + message);
        errors.push(message);
      }
    }
    results.set(id, {
      id,
      ok: errors.length === 1,
      error: errors.length === 1 ? errors[0] : errors.join('；'),
    });
  }
  return results;
}

/**
 * 对外服务：items 每条带 id（对话号）或 sessionDir（会话文件夹，从 history.jsonl 反查对话号）。
 * 先一批跑 agy conversations clean --yes，再把还在的 brain/<对话号> 送回收站；
 * agy 没装或跑失败就退回直接删，并把这个情况写进逐条结果的 error。
 * 返回的是每条对话号的结果 { id, ok, error }，假 agy、假回收站经选项注入，不碰真机。
 */
export async function deleteAntigravitySessions(options = {}) {
  const home = typeof options.home === 'string' ? options.home.trim() : '';
  const log = typeof options.log === 'function' ? options.log : () => {};
  const fs = fileOpsOf(options.fs);
  const env = isRecord(options.env) ? options.env : process.env;
  const results = [];
  if (home === '') return results;

  const cliDir = join(home, '.gemini', ANTIGRAVITY_CLI_DIR);
  if (!isInsideDir(join(home, '.gemini'), cliDir)) {
    log('warn', 'Antigravity 记录目录算出来不在 .gemini 下，没删：' + cliDir);
    return results;
  }

  const items = Array.isArray(options.items) ? options.items : [];
  const ids = [];
  let history = null;
  for (const item of items) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (id !== '') {
      if (CONVERSATION_ID.test(id) && !ids.includes(id)) ids.push(id);
      else results.push({ id, ok: false, error: '对话号格式不对，没删' });
      continue;
    }
    const sessionDir = typeof item.sessionDir === 'string' ? item.sessionDir.trim() : '';
    if (sessionDir === '') continue;
    if (history === null) {
      try {
        history = await fs.readText(join(cliDir, 'history.jsonl'));
      } catch {
        history = '';
      }
    }
    for (const found of antigravityConversationIds(history, sessionDir)) {
      if (!ids.includes(found)) ids.push(found);
    }
  }
  if (ids.length === 0) return results;

  const agy = await agyExecutable(env);
  if (agy === '') {
    const fallback = await removeDirectly(cliDir, ids, fs, '没找到 Antigravity 命令行', log);
    return [...results, ...fallback.values()];
  }

  const clean = await runAgyClean(ids, { agy, env, runAgy: options.runAgy });
  if (!clean.ok) {
    const fallback = await removeDirectly(cliDir, ids, fs, clean.reason, log);
    return [...results, ...fallback.values()];
  }

  for (const id of ids) {
    const brainDir = join(cliDir, 'brain', id);
    const errors = [];
    if (!isInsideDir(cliDir, brainDir)) {
      const message = '思考目录算出来不在 antigravity-cli 下，没删：' + brainDir;
      log('warn', 'Antigravity ' + message);
      errors.push(message);
    } else if (await fs.exists(brainDir)) {
      try {
        await fs.trash(brainDir);
      } catch (error) {
        const message = '思考目录送回收站失败：' + messageOf(error);
        log('warn', 'Antigravity ' + message);
        try {
          await fs.remove(brainDir);
        } catch (removeError) {
          errors.push(message + '；直接删也没成：' + messageOf(removeError));
        }
      }
    }
    results.push({ id, ok: errors.length === 0, error: errors.join('；') });
  }
  return results;
}

/**
 * 右栏「文件」「审阅」用到的 git：只读命令（看是不是仓库、列分支、哪些被忽略、改了哪些、某个文件的差异）。
 * 进程只经基座下发的 resources.exec.run 起（不弹黑框、卸载时收掉），不经 shell，参数逐个传；
 * 每条都带 GIT_OPTIONAL_LOCKS=0：git status 不顺手刷新索引、不抢 .git/index.lock，不跟成员正在跑的 git 打架。
 * 路径一律按字面（--literal-pathspecs），工作区相对路径先经契约的 workspaceRelativePath 收过。
 */
import { Buffer } from 'node:buffer';

/** 每条 git 都带的配置：长路径、不转换换行、中文文件名不转义、不起 fsmonitor、路径按字面。 */
export const GIT_PREFIX = Object.freeze([
  '-c',
  'core.longpaths=true',
  '-c',
  'core.autocrlf=false',
  '-c',
  'core.quotepath=false',
  // 仓库配置里的 fsmonitor 钩子会起外部程序：只读看一眼用不着，关掉。
  '-c',
  'core.fsmonitor=false',
  '--literal-pathspecs',
]);

const GIT_ENV = Object.freeze({ GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' });
const TIMEOUT_MS = 20_000;
/** 基座截断输出时加的尾巴（契约 EXEC_TRUNCATED_MARKER），这里只认它来判断截断。 */
const TRUNCATED_MARKER = '\n[... 输出已截断]';
/** 没有提交过的仓库拿空树比（SHA-1 仓库的固定值）。 */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
/** check-ignore 一次带多少个路径：Windows 命令行有长度上限。 */
const IGNORE_BATCH_CHARS = 6000;

/**
 * 跑一条 git：回 { code, stdout, stderr, truncated }；exec 不在、超时都当失败（code 为 null）。
 * exec 是基座的 resources.exec（单测注入同形状的真实现）。
 */
export async function runGit(exec, cwd, args, options = {}) {
  if (exec === null || typeof exec?.run !== 'function') {
    return { code: null, stdout: '', stderr: '缺少运行命令的能力', truncated: false };
  }
  let result;
  try {
    // check-ignore 收的是普通路径而不是路径规格，带 --literal-pathspecs 它会直接报错。
    const prefix = options.literal === false ? GIT_PREFIX.slice(0, -1) : GIT_PREFIX;
    result = await exec.run('git', [...prefix, ...args], {
      cwd,
      timeoutMs: options.timeoutMs ?? TIMEOUT_MS,
      env: GIT_ENV,
    });
  } catch (error) {
    return {
      code: null,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      truncated: false,
    };
  }
  let stdout = typeof result?.stdout === 'string' ? result.stdout : '';
  const truncated = stdout.endsWith(TRUNCATED_MARKER);
  if (truncated) stdout = stdout.slice(0, -TRUNCATED_MARKER.length);
  return {
    code: result?.timedOut === true ? null : (result?.code ?? null),
    stdout,
    stderr: typeof result?.stderr === 'string' ? result.stderr : '',
    truncated,
  };
}

/**
 * 工作区在不在 git 仓库里：在的话回 { top, prefix }（prefix 是工作区相对仓库根的前缀，带结尾 /，根上是空串）。
 * 不在、git 没装、跑不动都回 null。
 */
export async function gitRepoOf(exec, root) {
  const result = await runGit(exec, root, ['rev-parse', '--show-toplevel', '--show-prefix']);
  if (result.code !== 0) return null;
  const lines = result.stdout.split(/\r?\n/u);
  const top = (lines[0] ?? '').trim();
  if (top === '') return null;
  return { top, prefix: (lines[1] ?? '').trim() };
}

/** 本地分支名，按 git 的顺序。 */
export async function listBranches(exec, root) {
  const result = await runGit(exec, root, [
    'for-each-ref',
    '--format=%(refname:short)',
    'refs/heads/',
  ]);
  if (result.code !== 0) return [];
  return result.stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** 当前分支；分离头指针、还没提交过也回分支名（symbolic-ref 认得），读不到回空串。 */
export async function currentBranch(exec, root) {
  const result = await runGit(exec, root, ['symbolic-ref', '--short', '-q', 'HEAD']);
  return result.code === 0 ? result.stdout.trim() : '';
}

/** 有没有提交过：没提交过的仓库「未提交」拿空树比。 */
export async function hasHead(exec, root) {
  const result = await runGit(exec, root, ['rev-parse', '--verify', '-q', 'HEAD']);
  return result.code === 0;
}

/** 比分支时默认相对哪个：main、master 先，再挑第一个不是当前分支的。 */
export function defaultBase(branches, current) {
  for (const name of ['main', 'master']) {
    if (branches.includes(name) && name !== current) return name;
  }
  return branches.find((name) => name !== current) ?? '';
}

/**
 * 一批工作区相对路径里哪些被 .gitignore 忽略（git check-ignore，认全部 .gitignore 和反选规则）。
 * 回被忽略的那些组成的 Set；git 跑不动时当都没忽略。
 */
export async function ignoredPaths(exec, root, paths) {
  const ignored = new Set();
  let batch = [];
  let length = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    const result = await runGit(exec, root, ['check-ignore', '--', ...batch], { literal: false });
    // 0：有被忽略的；1：一个都没有；别的是出错，当都没忽略。
    if (result.code === 0) {
      const asked = new Set(batch);
      for (const line of result.stdout.split(/\r?\n/u)) {
        if (asked.has(line)) ignored.add(line);
      }
    }
    batch = [];
    length = 0;
  };
  for (const path of paths) {
    if (length + path.length > IGNORE_BATCH_CHARS) await flush();
    batch.push(path);
    length += path.length + 1;
  }
  await flush();
  return ignored;
}

/** 去掉仓库根到工作区的前缀；不在工作区里的回 null。 */
function insidePrefix(path, prefix) {
  if (prefix === '') return path;
  return path.startsWith(prefix) ? path.slice(prefix.length) : null;
}

const STATUS_BY_LETTER = Object.freeze({
  A: 'added',
  M: 'modified',
  D: 'deleted',
  T: 'typechange',
  U: 'conflicted',
});

/**
 * 读 `git status --porcelain=v1 -z --no-renames` 的输出：回 [{ path, status }]，path 相对工作区。
 * 两栏里有 U、或 AA/DD 是冲突；?? 是没进版本库的新文件；其余取工作树那栏，空着就取暂存那栏。
 */
export function parseStatus(output, prefix = '') {
  const items = [];
  for (const record of output.split('\0')) {
    if (record.length < 4) continue;
    const x = record[0];
    const y = record[1];
    const path = insidePrefix(record.slice(3), prefix);
    if (path === null || path === '' || path.endsWith('/')) continue;
    let status;
    if (x === '?' && y === '?') status = 'untracked';
    else if (x === '!' && y === '!') continue;
    else if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D'))
      status = 'conflicted';
    else status = STATUS_BY_LETTER[y] ?? STATUS_BY_LETTER[x] ?? 'modified';
    items.push({ path, status });
  }
  return items;
}

/**
 * 读 `git diff --numstat -z --no-renames --relative` 的输出：回 Map(路径 → { added, removed, binary })。
 * 二进制文件那两栏是「-」。
 */
export function parseNumstat(output) {
  const counts = new Map();
  for (const record of output.split('\0')) {
    const match = /^(\d+|-)\t(\d+|-)\t(.+)$/su.exec(record.replace(/^\n+/u, ''));
    if (match === null) continue;
    const binary = match[1] === '-' || match[2] === '-';
    counts.set(match[3], {
      added: binary ? null : Number(match[1]),
      removed: binary ? null : Number(match[2]),
      binary,
    });
  }
  return counts;
}

/** 读 `git diff --name-status -z --no-renames --relative` 的输出：回 [{ path, status }]。 */
export function parseNameStatus(output) {
  const parts = output.split('\0').filter((part) => part !== '');
  const items = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const letter = (parts[index] ?? '').trim().charAt(0);
    const path = parts[index + 1] ?? '';
    if (path === '') continue;
    items.push({ path, status: STATUS_BY_LETTER[letter] ?? 'modified' });
  }
  return items;
}

/** 差异原文只留第一个 @@ 起的部分（前面的 diff --git、index、---/+++ 头界面不要）；回 { diff, binary }。 */
export function hunksOf(output) {
  if (/^Binary files .* differ$/mu.test(output) || /^GIT binary patch$/mu.test(output)) {
    return { diff: '', binary: true };
  }
  const at = output.search(/^@@ /mu);
  return { diff: at < 0 ? '' : output.slice(at), binary: false };
}

/** 差异按字节上限截在整行上；回 { text, truncated }。 */
export function clipDiff(text, limitBytes) {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= limitBytes) return { text, truncated: false };
  const head = Buffer.from(text, 'utf8')
    .subarray(0, limitBytes)
    .toString('utf8')
    .replace(/�$/u, '');
  const cut = head.lastIndexOf('\n');
  return { text: cut > 0 ? head.slice(0, cut + 1) : head, truncated: true };
}

/** 新文件（还没进版本库）的差异：整份都是加上的行，照统一格式写一个块。 */
export function addedFileDiff(text) {
  if (text === '') return '';
  const lines = text.split(/\r?\n/u);
  if (lines[lines.length - 1] === '') lines.pop();
  return [`@@ -0,0 +1,${String(lines.length)} @@`, ...lines.map((line) => `+${line}`)].join('\n');
}

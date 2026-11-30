import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import process from 'node:process';

const DEFAULT_CASE_INSENSITIVE = process.platform === 'win32';
const GIT_PATH_PREFIX = ['-c', 'core.longpaths=true', '-c', 'core.autocrlf=false'];
const PATH_TIMEOUT_MS = 30_000;
const MISSING_PATH_PATTERN =
  /ENOENT|no such file or directory|系统找不到指定的路径|找不到指定的路径/i;

let pathDeps = null;
const canonicalCache = new Map();

function toSlash(value) {
  return value.split('\\').join('/');
}

function resolved(input, base) {
  return resolve(base, input);
}

function cacheKey(absolute) {
  return toSlash(absolute);
}

function rememberCanonical(absolute, canonical) {
  canonicalCache.set(cacheKey(absolute), canonical);
}

function cachedCanonical(absolute) {
  return canonicalCache.get(cacheKey(absolute));
}

function requirePathDeps() {
  if (pathDeps === null) {
    throw new Error('路径解析尚未注入受控 exec 接口');
  }
  return pathDeps;
}

/** 插件入口调用；路径解析只借受控 exec.run 跑 git，不读作用域外文件。 */
export function configurePathDeps(deps = {}) {
  const exec = deps.exec;
  if (exec === null || typeof exec?.run !== 'function') {
    throw new Error('路径解析缺少受控 exec.run 接口');
  }
  pathDeps = { exec };
  canonicalCache.clear();
}

function canonicalDirectoryFromGit(stdout) {
  const lines = String(stdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const top = lines[0] ?? '';
  if (top === '') {
    return null;
  }
  const prefix = lines[1] ?? '';
  return prefix === '' ? top : join(top, prefix);
}

/**
 * 在目标目录下跑 git 判存在并解长路径。
 * - repo：目录在 git 工作树里，stdout 给出顶层与前缀；
 * - outside：目录存在但不是 git 仓库（或上层没有仓库），保持字面量；
 * - missing：git 因 cwd 不存在而起不来，交给上层继续找父目录。
 */
async function probeGit(directory) {
  const { exec } = requirePathDeps();
  let result;
  try {
    result = await exec.run(
      'git',
      [...GIT_PATH_PREFIX, 'rev-parse', '--show-toplevel', '--show-prefix'],
      { cwd: directory, timeoutMs: PATH_TIMEOUT_MS },
    );
  } catch {
    return { kind: 'missing' };
  }
  if (result.timedOut === true) {
    return { kind: 'missing' };
  }
  if (result.code === 0) {
    const canonical = canonicalDirectoryFromGit(result.stdout);
    return canonical === null ? { kind: 'outside', exists: true } : { kind: 'repo', canonical };
  }
  const stderr = String(result.stderr ?? '');
  return MISSING_PATH_PATTERN.test(stderr)
    ? { kind: 'missing' }
    : { kind: 'outside', exists: true };
}

/**
 * 把用户给的路径交给 git 解析并写进缓存，后续同步 normalizePath/relativeTo 直接命中。
 * 非 git 仓库路径保持原样，normalized=false；缓存只记路径，不冒充已规范化。
 */
export async function resolvePathForRepo(input, base = process.cwd()) {
  const original = resolved(String(input), base);
  let current = original;
  const tail = [];
  for (;;) {
    const probe = await probeGit(current);
    if (probe.kind === 'repo') {
      const path = join(probe.canonical, ...tail);
      rememberCanonical(original, path);
      return { path, originalPath: original, normalized: true, exists: tail.length === 0 };
    }
    if (probe.kind === 'outside') {
      rememberCanonical(original, original);
      return {
        path: original,
        originalPath: original,
        normalized: false,
        exists: tail.length === 0 && probe.exists,
      };
    }
    const parent = dirname(current);
    if (parent === current) {
      rememberCanonical(original, original);
      return { path: original, originalPath: original, normalized: false, exists: false };
    }
    tail.unshift(basename(current));
    current = parent;
  }
}

/** 判存在也走受控 git；非仓库路径只能判定“不是 git 工作树”，不借作用域外 fs。 */
export async function pathExistsForRepo(input, base = process.cwd()) {
  return (await resolvePathForRepo(input, base)).exists;
}

/** Windows 的 8.3 短路径和 git 输出的长路径要指向同一条路径。 */
function canonicalize(absolute) {
  return cachedCanonical(absolute) ?? absolute;
}

export function normalizePath(
  input,
  base = process.cwd(),
  caseInsensitive = DEFAULT_CASE_INSENSITIVE,
) {
  const value = toSlash(canonicalize(resolved(String(input), base))).replace(/\/{2,}/g, '/');
  return caseInsensitive ? value.toLowerCase() : value;
}

export function relativeTo(root, candidate) {
  const from = canonicalize(resolved(String(root), process.cwd()));
  const to = canonicalize(resolved(String(candidate), from));
  return toSlash(relative(from, to)).replace(/^\.\//, '');
}

export function isInside(root, candidate, caseInsensitive = DEFAULT_CASE_INSENSITIVE) {
  const normalizedRoot = normalizePath(root, process.cwd(), caseInsensitive);
  const normalizedCandidate = normalizePath(candidate, root, caseInsensitive);
  return (
    normalizedCandidate === normalizedRoot ||
    normalizedCandidate.startsWith(
      normalizedRoot.endsWith('/') ? normalizedRoot : `${normalizedRoot}/`,
    )
  );
}

function normalizeRelative(value) {
  const parts = [];
  for (const part of toSlash(String(value)).split('/')) {
    if (part === '' || part === '.') {
      continue;
    }
    if (part === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') {
        parts.pop();
      } else {
        parts.push('..');
      }
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function globToRegExp(pattern, caseInsensitive) {
  let source = '^';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index += 1;
        if (pattern[index + 1] === '/') {
          index += 1;
          source += '(?:[^/]+/)*';
        } else {
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
      continue;
    }
    if (char === '?') {
      source += '[^/]';
      continue;
    }
    source += escapeRegex(char);
  }
  source += '$';
  return new RegExp(source, caseInsensitive ? 'i' : '');
}

function patternToRelative(pattern, worktreePath, caseInsensitive) {
  const value = String(pattern);
  const absolute = isAbsolute(value) || /^[A-Za-z]:\//.test(value) || value.startsWith('/');
  if (!absolute) {
    const relativePattern = normalizeRelative(value);
    return relativePattern.startsWith('..') ? null : relativePattern;
  }
  if (!isInside(worktreePath, value, caseInsensitive)) {
    return null;
  }
  const relativePattern = normalizeRelative(relativeTo(worktreePath, value));
  return relativePattern.startsWith('..') ? null : relativePattern;
}

export function sanitizeBranchPart(taskId, maxLength = 40) {
  const part = String(taskId)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
  return part === '' ? 'task' : part;
}

export function branchNameFor(taskId, usedBranches = []) {
  const base = `pa/${sanitizeBranchPart(taskId)}`;
  const used = new Set(usedBranches);
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export function taskDirectory(taskId) {
  const part = String(taskId)
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\.\./g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return part === '' ? 'task' : part;
}

export function checkWritePath(options) {
  const caseInsensitive = options.caseInsensitive ?? DEFAULT_CASE_INSENSITIVE;
  const normalizedPath = normalizePath(
    options.candidatePath,
    options.worktreePath,
    caseInsensitive,
  );
  const relativePath = normalizeRelative(relativeTo(options.worktreePath, options.candidatePath));
  if (!isInside(options.worktreePath, options.candidatePath, caseInsensitive)) {
    return {
      result: 'outside',
      normalizedPath,
      relativePath,
      reason: '路径不在工作副本内',
    };
  }
  const patterns = options.allowedPaths
    .map((pattern) => patternToRelative(pattern, options.worktreePath, caseInsensitive))
    .filter((pattern) => pattern !== null && pattern !== '')
    .map((pattern) => globToRegExp(pattern, caseInsensitive));
  if (patterns.some((pattern) => pattern.test(relativePath))) {
    return { result: 'allowed', normalizedPath, relativePath, reason: '' };
  }
  return {
    result: 'blocked',
    normalizedPath,
    relativePath,
    reason: '路径在工作副本内但不在白名单',
  };
}

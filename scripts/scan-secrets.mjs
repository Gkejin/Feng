#!/usr/bin/env node
/**
 * 密钥扫描：npx pnpm scan:secrets [--target <目录>]... | [--files <文件>]...
 * 不给 --target / --files 时扫全仓库；--files 只扫传进来的文件（提交钩子用），
 * 规则、允许清单和全仓扫描一致。命中不为 0 退出码 1，为 0 退出码 0。允许清单在 config/.secrets-allow。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findSecrets, redact } from '../packages/redact/index.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '参考源码', '运行数据']);
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_LINE_SHOWN = 200;
/** 值长这样的是环境变量名（FENG_MODEL_API_KEY、GITHUB_TOKEN）：只写了去哪读密钥，不是密钥本身。 */
const ENV_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u;

function parseArgs(argv) {
  const targets = [];
  const files = [];
  let sawFiles = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') {
      // pnpm 会把 `pnpm run x -- --target ...` 里的分隔符原样透传，忽略它。
      continue;
    }
    if (arg === '--files') {
      // --files 后面全部当文件路径（lint-staged 把暂存文件接在后面）。
      sawFiles = true;
      continue;
    }
    if (sawFiles) {
      files.push(resolve(arg));
      continue;
    }
    if (arg === '--target' || arg === '-t') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error('--target 后面要跟一个目录');
      }
      targets.push(resolve(value));
      index += 1;
    } else if (arg.startsWith('--target=')) {
      const value = arg.slice('--target='.length);
      if (value === '') throw new Error('--target 后面要跟一个目录');
      targets.push(resolve(value));
    } else if (arg === '--help' || arg === '-h') {
      console.log('用法：node scripts/scan-secrets.mjs [--target <目录>]... | [--files <文件>]...');
      process.exit(0);
    } else {
      throw new Error(`不认识的参数：${arg}`);
    }
  }
  if (sawFiles) {
    if (files.length === 0) throw new Error('--files 后面要跟至少一个文件');
    return { targets: [], files };
  }
  return { targets: targets.length > 0 ? targets : [REPO_ROOT], files: [] };
}

function globToRegExp(glob) {
  const pattern = glob.replace(/\\/g, '/');
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        source += '.*';
        index += 1;
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

function loadAllowList() {
  const file = join(REPO_ROOT, 'config', '.secrets-allow');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map(globToRegExp);
}

function toDisplayPath(file) {
  const inside = relative(REPO_ROOT, file);
  if (inside !== '' && !inside.startsWith('..') && !inside.startsWith(sep)) {
    return inside.split(sep).join('/');
  }
  return file.split(sep).join('/');
}

function collectFiles(root, files) {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    console.error(`跳过读不了的目标：${root}`);
    return;
  }
  for (const entry of entries) {
    const full = join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      collectFiles(full, files);
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
}

/** --files 传进来的路径：跳过不存在、不是文件、落在跳过目录里和重复的。 */
function isScannableFile(file) {
  const parts = file.split(/[\\/]+/u);
  if (parts.some((part) => SKIP_DIRS.has(part))) return false;
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function readScannableText(file) {
  let size;
  try {
    size = statSync(file).size;
  } catch {
    return null;
  }
  if (size === 0 || size > MAX_BYTES) return null;
  let buffer;
  try {
    buffer = readFileSync(file);
  } catch {
    return null;
  }
  if (buffer.includes(0)) return null;
  return buffer.toString('utf8');
}

function lineStartsOf(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') starts.push(index + 1);
  }
  return starts;
}

function lineOf(lineStarts, offset) {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (lineStarts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

function main() {
  let args;
  let allowList;
  try {
    args = parseArgs(process.argv.slice(2));
    allowList = loadAllowList();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }

  const files = [];
  if (args.files.length > 0) {
    const seen = new Set();
    for (const file of args.files) {
      if (seen.has(file) || !isScannableFile(file)) continue;
      seen.add(file);
      files.push(file);
    }
  } else {
    for (const target of args.targets) collectFiles(target, files);
  }

  let scanned = 0;
  let allowed = 0;
  let findings = 0;
  for (const file of files) {
    const display = toDisplayPath(file);
    if (allowList.some((pattern) => pattern.test(display))) {
      allowed += 1;
      continue;
    }
    const text = readScannableText(file);
    if (text === null) continue;
    const hits = findSecrets(text).filter((hit) => isSecretFinding(text, hit));
    if (hits.length === 0) {
      scanned += 1;
      continue;
    }
    scanned += 1;
    const lines = text.split(/\r?\n/);
    const starts = lineStartsOf(text);
    for (const hit of hits) {
      const lineNo = lineOf(starts, hit.start);
      findings += 1;
      console.log(`${display}:${lineNo}: ${hit.rule}`);
      const source = (lines[lineNo - 1] ?? '').trim();
      const shown = redact(source);
      console.log(
        `  ${shown.length > MAX_LINE_SHOWN ? `${shown.slice(0, MAX_LINE_SHOWN)}…` : shown}`,
      );
    }
  }

  if (findings > 0) {
    console.log(
      `命中 ${findings} 处，扫描 ${scanned} 个文件，允许清单跳过 ${allowed} 个路径；退出码 1。`,
    );
    return 1;
  }
  console.log(`命中 0 条，扫描 ${scanned} 个文件，允许清单跳过 ${allowed} 个路径。`);
  return 0;
}

/**
 * 通用赋值命中里，只有右边是字符串字面量才算明文密钥。
 * 函数调用、成员访问、标识符只是写了「去哪取值」，不是密钥本身。
 * @param {string} text
 * @param {{rule: string, start: number, end: number, length: number}} hit
 */
export function isSecretFinding(text, hit) {
  if (hit.rule !== 'generic-assignment') return true;
  const value = text.slice(hit.start, hit.end);
  if (ENV_NAME.test(value)) return false;
  const before = text[hit.start - 1];
  return before === '"' || before === "'";
}

// 被单测 import 时不执行扫描；直接 node 运行时照旧。
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = main();
}

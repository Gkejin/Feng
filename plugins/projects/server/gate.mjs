/**
 * 防泄露门禁：对一个已登记目录做只读扫描，逐条给出文件和行号。
 * 规则和本仓库 scripts/check-private-paths.mjs、scripts/public-gate.mjs、packages/redact 同一口径，
 * 但对任意目录通用；所有读盘都走插件拿到的只读 ScopedFs，不碰 node:fs。
 * 报出来的问题只说是哪一类、在哪一行，绝不带命中的原文（密钥、私人词、用户名都不回显）。
 */
import { Buffer } from 'node:buffer';
import { join } from 'node:path';
import { findSecrets } from '@feng/redact';
import { isInsideRoot, pathKey, relativeInRoot } from './paths.mjs';

/** 全仓体检跳过的目录：依赖、构建产物、版本库自身和缓存。 */
export const SKIP_DIRS = Object.freeze(
  new Set(['node_modules', '.git', 'dist', 'build', '.cache', 'coverage', '.next', '.turbo']),
);
/** 单个文本文件超过这个大小就不读内容（和本仓库密钥扫描一致）。 */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;
/**
 * 超过读取上限时按扩展名认二进制：插件的只读文件口子对超过上限的文件整个拒读、不能只读开头，
 * 所以图片、压缩包、字体、音视频、可执行文件这些按名字跳过，其余一律当文本报「内容没查到」。
 */
const BINARY_EXTENSIONS = new Set(
  (
    'png jpg jpeg gif webp bmp ico icns tif tiff psd heic avif svgz ' +
    'zip 7z rar gz tgz bz2 xz zst tar jar war nupkg vsix asar ' +
    'woff woff2 ttf otf eot ' +
    'mp3 mp4 m4a wav ogg flac aac mov avi mkv webm wmv ' +
    'exe dll so dylib node bin dat pak msi dmg iso img wasm pdb lib a o obj class pyc ' +
    'pdf doc docx xls xlsx ppt pptx odt ods odp ' +
    'sqlite sqlite3 db mdb parquet onnx pt pth safetensors gguf ckpt h5 npy npz'
  ).split(' '),
);

/** 按扩展名认二进制（右栏文件预览也用这份）。 */
export function binaryByName(relative) {
  const dot = relative.lastIndexOf('.');
  if (dot < 0 || dot < relative.lastIndexOf('/')) return false;
  return BINARY_EXTENSIONS.has(relative.slice(dot + 1).toLowerCase());
}
/** 超过这个大小的文件在公开体检里单独报出来（和本仓库公开门禁一致）。 */
export const LARGE_FILE_BYTES = 5 * 1024 * 1024;
/** 一次体检最多看多少个文件、钻多深，防止误登记了整块硬盘时卡住。 */
export const MAX_FILES = 20000;
export const MAX_DEPTH = 40;
/** 一次最多回多少条问题；再多也只说总数，界面不至于被撑爆。 */
export const MAX_ISSUES = 200;

/** 值长这样的是环境变量名：只写了去哪读密钥，不是密钥本身。 */
const ENV_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u;

/** 用户目录里这些名字是文档和测试常用的占位写法，不算泄露。 */
const PLACEHOLDER_USERS = new Set([
  'me',
  'you',
  'someone',
  'user',
  'username',
  'user-name',
  'your-name',
  'yourname',
  'name',
  'example',
  'public',
  'default',
  'default user',
  'all users',
  'shared',
  'guest',
  'admin',
  'runner',
  'test',
  'xxx',
  'foo',
  'demo',
]);

// 三种系统的本机用户目录写法；名字那一段捕获出来只做占位判断，不进报告。
const USER_DIR_PATTERNS = [
  /(?<![A-Za-z0-9])[A-Za-z]:[\\/]+Users[\\/]+([^\\/\s'"`<>|:*?]+)/giu,
  /(?<![A-Za-z0-9_.~-])\/Users\/([^/\s'"`<>|]+)/gu,
  /(?<![A-Za-z0-9_.~-])\/home\/([^/\s'"`<>|]+)/gu,
];

// 公开仓库禁写带日期的聊天原话摘录和个人隐私设定；用 Unicode 写法，免得自家检查脚本扫到本文件误报。
const CHAT_QUOTE_PATTERN = /(?:\u7528\u6237\s*20\d{2}-\d{2}-\d{2}|\u7528\u6237\s*\u539f\u8bdd)/u;
const PRIVATE_PROFILE_PATTERN = /\u6b8b\u969c/u;

/** 问题类别的中文说明；界面直接显示这一句，后面跟文件和行号。 */
export const ISSUE_TEXT = Object.freeze({
  secret: '疑似密钥或令牌',
  'local-path': '出现本机用户目录',
  'private-word': '出现私人词表里的字',
  'chat-quote': '出现聊天原话摘录',
  'private-profile': '出现个人隐私设定',
  'user-data': '用户数据目录或数据库文件不该进公开仓库',
  'large-file': '文件超过 5 MB',
  'too-large-to-scan': '文本文件超过 2 MB，内容没查到',
  unreadable: '这个文件读不了，没查到',
});

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function placeholderUser(name) {
  const lower = name.trim().toLowerCase();
  if (lower === '' || PLACEHOLDER_USERS.has(lower)) return true;
  // %USERNAME%、${USER}、<name>、$HOME 这类变量和尖括号占位。
  if (/^[%$<{[]/u.test(lower) || lower.includes('*')) return true;
  // 中文占位：某人、你的用户名。
  return /^(?:某|你)/u.test(lower);
}

/** 一行里有没有不是占位的本机用户目录。 */
export function lineHasLocalUserDir(line) {
  for (const pattern of USER_DIR_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of line.matchAll(pattern)) {
      const name = match[1] ?? '';
      if (!placeholderUser(name)) return true;
    }
  }
  return false;
}

/**
 * 读私人词表的文本：一行一个，`#` 开头是注释，少于两个字的不算，统一转小写。
 */
export function parsePrivateWords(text) {
  if (typeof text !== 'string') return [];
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim().toLowerCase())
    .filter((word) => word.length >= 2 && !word.startsWith('#'));
}

/** 和本仓库 scan-secrets 一样的 glob：`*` 不跨目录，`**` 跨目录，`?` 一个字。 */
export function globToRegExp(glob) {
  const pattern = glob.replace(/\\/gu, '/');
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
      source += char.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    }
  }
  return new RegExp(`^${source}$`, 'u');
}

/** 项目根目录 `.secrets-allow`：一行一个 glob，`#` 开头是注释；命中的文件不做密钥检查。 */
export function parseAllowList(text) {
  if (typeof text !== 'string') return [];
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map(globToRegExp);
}

/**
 * 根目录 `.gitignore` 的简化读法：只为全仓体检少看 Git 本来就不收的文件。
 * 规则里有 `!` 反选就整份不用（宁可多查也不漏查）；只认根目录这一份。
 */
export function parseGitignore(text) {
  if (typeof text !== 'string') return [];
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
  if (lines.some((line) => line.startsWith('!'))) return [];
  const rules = [];
  for (const raw of lines) {
    let line = raw.replace(/\/+$/u, '');
    if (line === '') continue;
    const anchored = line.startsWith('/') || line.slice(0, -1).includes('/');
    line = line.replace(/^\/+/u, '');
    if (line === '') continue;
    rules.push({ anchored, regex: globToRegExp(line) });
  }
  return rules;
}

/** 相对路径（用 / 分隔）被根 .gitignore 忽略了没有：自己或任一上层命中都算。 */
export function ignoredByGitignore(rules, relative) {
  if (rules.length === 0) return false;
  const parts = relative.split('/');
  for (let end = 1; end <= parts.length; end += 1) {
    const prefix = parts.slice(0, end).join('/');
    const name = parts[end - 1] ?? '';
    for (const rule of rules) {
      if (rule.anchored ? rule.regex.test(prefix) : rule.regex.test(name)) return true;
    }
  }
  return false;
}

/** 路径本身就是用户数据：任一层叫「运行数据」「数据」，或是数据库文件（含日志附件）。 */
export function isUserDataPath(relative) {
  const parts = relative.split('/');
  if (parts.some((part) => part === '运行数据' || part === '数据')) return true;
  return /\.(?:db|sqlite3?)(?:-wal|-shm|-journal)?$/iu.test(relative);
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
    if ((lineStarts[mid] ?? 0) <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

/** 和本仓库密钥扫描同一条放行：通用赋值规则只认带引号的字面量，环境变量名不算。 */
function isSecretFinding(text, hit) {
  if (hit.rule !== 'generic-assignment') return true;
  const value = text.slice(hit.start, hit.end);
  if (ENV_NAME.test(value)) return false;
  const before = text[hit.start - 1];
  return before === '"' || before === "'";
}

/**
 * 查一段文本。mode 为 'full' 时查全部类别，'secrets' 时只查密钥。
 * 返回 [{kind, line, rule?}]，不带原文。
 */
export function scanText(text, { mode = 'full', privateWords = [], checkSecrets = true } = {}) {
  const found = [];
  if (checkSecrets) {
    const hits = findSecrets(text).filter((hit) => isSecretFinding(text, hit));
    if (hits.length > 0) {
      const starts = lineStartsOf(text);
      for (const hit of hits)
        found.push({ kind: 'secret', line: lineOf(starts, hit.start), rule: hit.rule });
    }
  }
  if (mode !== 'full') return found;
  const lines = text.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const lineNo = index + 1;
    if (lineHasLocalUserDir(line)) found.push({ kind: 'local-path', line: lineNo });
    if (privateWords.length > 0) {
      const lower = line.toLowerCase();
      if (privateWords.some((word) => lower.includes(word))) {
        found.push({ kind: 'private-word', line: lineNo });
      }
    }
    if (CHAT_QUOTE_PATTERN.test(line)) found.push({ kind: 'chat-quote', line: lineNo });
    if (PRIVATE_PROFILE_PATTERN.test(line)) found.push({ kind: 'private-profile', line: lineNo });
  }
  return found.sort((left, right) => left.line - right.line);
}

/** 拼成对外的一条问题：类别、相对路径、行号和一句中文；不带命中的原文。 */
function issueOf(kind, file, line, rule) {
  const issue = { kind, file, line: line ?? null, message: ISSUE_TEXT[kind] ?? '有问题' };
  if (rule !== undefined) issue.rule = rule;
  return issue;
}

async function readOptionalText(fs, path) {
  try {
    if (!(await fs.exists(path))) return null;
    return await fs.readText(path);
  } catch {
    return null;
  }
}

/** 这个路径是普通文件就回大小；目录、链接或读不到回 null。 */
async function fileSize(fs, path) {
  try {
    return await fs.size(path);
  } catch {
    return null;
  }
}

/** 真实路径；读不到就用原路径（让后面的读盘报原始错误）。 */
async function realOf(fs, path) {
  try {
    return await fs.realpath(path);
  } catch {
    return path;
  }
}

/**
 * 是真目录（不是链到别处的链接）才回 true；链接一律不跟进去。
 * 拿「父目录的真实路径 + 名字」和子目录的真实路径比：系统临时目录的短名、macOS 的 /private 前缀两边一样，不会误判。
 */
async function isRealDirectory(fs, path, parentReal, name) {
  try {
    const real = await fs.realpath(path);
    if (pathKey(real) !== pathKey(join(parentReal, name))) return false;
    await fs.list(path);
    return true;
  } catch {
    return false;
  }
}

/** 内容里有 NUL 字节就当二进制，不按文本扫（右栏文件预览也用这份）。 */
export function looksBinary(bytes) {
  const limit = Math.min(bytes.length, 8000);
  for (let index = 0; index < limit; index += 1) {
    if (bytes[index] === 0) return true;
  }
  return false;
}

/**
 * 全仓走一遍：跳过依赖和构建目录、链接、根 .gitignore 忽略的路径和 skipRoots 里的目录。
 * 回 { files: [{relative, path, size}], truncated }。
 */
async function walkFiles(fs, root, { skipRoots, gitignore }) {
  const files = [];
  let truncated = false;
  const stack = [{ dir: root, real: await realOf(fs, root), depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    let names;
    try {
      names = await fs.list(current.dir);
    } catch {
      continue;
    }
    names.sort();
    for (const name of names) {
      if (files.length >= MAX_FILES) {
        truncated = true;
        return { files, truncated };
      }
      const path = join(current.dir, name);
      const relative = relativeInRoot(root, path) ?? name;
      if (ignoredByGitignore(gitignore, relative)) continue;
      const size = await fileSize(fs, path);
      if (size !== null) {
        files.push({ relative, path, size });
        continue;
      }
      if (SKIP_DIRS.has(name)) continue;
      if (skipRoots.some((skip) => isInsideRoot(skip, path))) continue;
      if (current.depth + 1 > MAX_DEPTH) {
        truncated = true;
        continue;
      }
      if (await isRealDirectory(fs, path, current.real, name)) {
        stack.push({ dir: path, real: join(current.real, name), depth: current.depth + 1 });
      }
    }
  }
  return { files, truncated };
}

/** 能列出内容的就是目录（增量模式里给的是目录就不当文件报）。 */
async function isDirectory(fs, path) {
  try {
    await fs.list(path);
    return true;
  } catch {
    return false;
  }
}

/** 增量模式：只看调用方给的文件（相对项目根或绝对路径都行），出了根目录的忽略。 */
async function listedFiles(fs, root, list) {
  const files = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item !== 'string' || item.trim() === '') continue;
    const absolute = /^(?:[A-Za-z]:[\\/]|[\\/])/u.test(item) ? item : join(root, item);
    if (!isInsideRoot(root, absolute)) continue;
    const relative = relativeInRoot(root, absolute);
    if (relative === null || relative === '' || seen.has(pathKey(relative))) continue;
    if (relative.split('/').some((part) => SKIP_DIRS.has(part) || part === '..')) continue;
    seen.add(pathKey(relative));
    const size = await fileSize(fs, absolute);
    // 已经删掉的文件不用查；读不到的照样报一条，别当通过。
    if (size === null) {
      let exists;
      try {
        exists = await fs.exists(absolute);
      } catch {
        exists = true;
      }
      if (exists && !(await isDirectory(fs, absolute)))
        files.push({ relative, path: absolute, size: null });
      continue;
    }
    files.push({ relative, path: absolute, size });
  }
  return files;
}

/**
 * 跑一次门禁。
 * - fs：能只读到 root 的 ScopedFs。
 * - mode：'full' 查全部类别；'secrets' 只查密钥（私人项目默认）。
 * - files：给了就是并回前的增量检查，只看这些文件；不给就是全仓体检，另报超大文件。
 * - privateWords：已转小写的私人词。
 * - skipRoots：体检时不进去的目录（比如风自己的数据文件夹）。
 * - shouldStop：每查一个文件前问一次，回真就停（插件关掉了），结果带 aborted、不算通过。
 * 回 { ok, scanned, total, truncated, issues }；issues 最多 MAX_ISSUES 条。
 */
export async function runGateScan(fs, root, options = {}) {
  const mode = options.mode === 'secrets' ? 'secrets' : 'full';
  const privateWords = Array.isArray(options.privateWords) ? options.privateWords : [];
  const skipRoots = Array.isArray(options.skipRoots) ? options.skipRoots : [];
  const incremental = Array.isArray(options.files);
  const shouldStop = typeof options.shouldStop === 'function' ? options.shouldStop : () => false;
  let aborted = false;
  const allow = parseAllowList(await readOptionalText(fs, join(root, '.secrets-allow')));
  const gitignore = incremental
    ? []
    : parseGitignore(await readOptionalText(fs, join(root, '.gitignore')));

  const walked = incremental
    ? { files: await listedFiles(fs, root, options.files), truncated: false }
    : await walkFiles(fs, root, { skipRoots, gitignore });

  const issues = [];
  let total = 0;
  let scanned = 0;
  const push = (issue) => {
    total += 1;
    if (issues.length < MAX_ISSUES) issues.push(issue);
  };

  for (const file of walked.files) {
    if (shouldStop()) {
      aborted = true;
      break;
    }
    if (mode === 'full' && isUserDataPath(file.relative)) {
      push(issueOf('user-data', file.relative, null));
    }
    if (file.size === null) {
      push(issueOf('unreadable', file.relative, null));
      continue;
    }
    const reportedLarge = !incremental && mode === 'full' && file.size > LARGE_FILE_BYTES;
    if (reportedLarge) push(issueOf('large-file', file.relative, null));
    if (file.size === 0) continue;
    if (file.size > MAX_TEXT_BYTES) {
      // 超过读取上限的内容查不到：图片、压缩包这类二进制照旧跳过，文本文件一律报一条，
      // 别让 2 到 5 MB、或增量和只查密钥模式下的大文本整个漏过去（复审 R15）。
      if (!reportedLarge && !binaryByName(file.relative)) {
        push(issueOf('too-large-to-scan', file.relative, null));
      }
      continue;
    }
    let bytes;
    try {
      bytes = await fs.readBytes(file.path, { maxBytes: MAX_TEXT_BYTES });
    } catch {
      push(issueOf('unreadable', file.relative, null));
      continue;
    }
    if (looksBinary(bytes)) continue;
    scanned += 1;
    const text = Buffer.from(bytes).toString('utf8');
    const checkSecrets = !allow.some((pattern) => pattern.test(file.relative));
    for (const hit of scanText(text, { mode, privateWords, checkSecrets })) {
      push(issueOf(hit.kind, file.relative, hit.line, hit.rule));
    }
  }

  return {
    // 文件太多或目录太深没走完（incomplete）就不算通过：没查到的地方可能正有问题（复审 R15）。
    ok: total === 0 && !walked.truncated && !aborted,
    mode,
    scanned,
    files: walked.files.length,
    total,
    truncated: walked.truncated || total > issues.length,
    incomplete: walked.truncated,
    ...(aborted ? { aborted: true } : {}),
    issues,
  };
}

/** 体检结果的摘要，存进清单给项目卡显示。 */
export function gateSummaryOf(result, at) {
  if (!isRecord(result)) return null;
  return {
    at,
    ok: result.ok === true,
    total: typeof result.total === 'number' ? result.total : 0,
    scanned: typeof result.scanned === 'number' ? result.scanned : 0,
    truncated: result.truncated === true,
    incomplete: result.incomplete === true,
  };
}

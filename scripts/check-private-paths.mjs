import { readdirSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 公开源码里不许出现维护者私人工作区的盘符路径。只认带盘符的路径，
// 「工作库根目录」这类普通变量名不算；测试夹具统一用 D:/repo、D:/workspace 这类通用路径。
// 另外不许出现本机用户目录（X:/Users/<本机用户名>/ 及其 8.3 短名写法），夹具统一用 C:/Users/me 这类通用名。
const PRIVATE_PARTS = ['工作库', 'Ai项目', 'Ai-Memory'];
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|md|json|html|css|ya?ml)$/u;
const IMAGE_FILE = /\.(?:png|jpe?g|webp|gif|bmp|avif|ico)$/iu;
// 公开仓库只允许白名单目录保存受控产品图标与自动化测试视觉基线，防止意外把聊天或桌面截图提交进公开仓。
const ALLOWED_IMAGE_PREFIXES = [
  'apps/shell/assets/',
  'apps/ui/src/assets/',
  'tests/e2e/截图/',
  'tests/e2e/视觉基线/',
];
const DRIVE_PATH = /[A-Za-z]:[\\/]+[^\s'"`<>]+/gu;
// 公开仓库禁止写入维护者带日期的聊天原话摘录与不应公开的个人隐私设定；用 Unicode 写法避免本脚本自扫误报。
const USER_CHAT_QUOTE_PATTERN =
  /(?:\u7528\u6237\s*20\d{2}-\d{2}-\d{2}|\u7528\u6237\s*\u539f\u8bdd)/u;
const PRIVATE_PROFILE_PATTERN = /\u6b8b\u969c/u;
// 公开文档与代码禁止引用 GitHub 评论附件图片链接或本机对话截图缓存路径；拼接写法避免本脚本自扫误报。
const GITHUB_ATTACHMENT_URL_PATTERN = new RegExp(
  'https?://(?:user-images\\.github' +
    'usercontent\\.com/|github\\.com/user-attach' +
    'ments/assets/)',
  'iu',
);
const LOCAL_UPLOAD_CACHE_PATTERN = new RegExp('\\.user_' + 'uploaded[\\\\/]', 'iu');
// 任务卡口吻检查器、其单测和机制说明里本身包含待检测的词样，跳过聊天原话一项，私人路径与私人词仍照查。
const CHAT_QUOTE_EXEMPT_FILES = new Set([
  'plugins/task-board/center/publish.mjs',
  'tests/unit/task-center-card-voice.test.ts',
  'docs/机制/派活/发布和改卡.md',
]);
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  '.git',
  '.cache',
  'coverage',
  'vendor',
  '运行数据',
  'sessions',
  '发布',
  // 「Magpie 智能体」插件按本机路径现写，不进仓库（.gitignore 忽略）。
  'Magpie插件',
]);

function isPrivateDrivePath(value) {
  return PRIVATE_PARTS.some((part) => value.split(/[\\/]+/u).includes(part));
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** 本机用户目录：X:/Users/<用户名>/ 和 8.3 短名 X:/Users/<前6字符>~数字/，大小写不分、正反斜杠都认。 */
function localUserPattern(username) {
  if (username === '') return undefined;
  const names = [escapeRegExp(username)];
  // Windows 8.3 短名：用户名去掉空格和点后取前 6 个字符，再接 ~ 和数字
  if (username.length > 8 || /[ .]/u.test(username)) {
    names.push(`${escapeRegExp(username.replace(/[ .]/gu, '').slice(0, 6))}~\\d+`);
  }
  return new RegExp(`[A-Za-z]:[\\\\/]+Users[\\\\/]+(?:${names.join('|')})[\\\\/]+`, 'iu');
}

/** 本脚本所在仓库的根目录：私人词表跟着它找，查别的目录（公开副本）时也用维护者本机这一份。 */
const SCRIPT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 本机私人词表：维护者自己的名字、邮箱、账号这类不该进公开仓库的字，一行一个，`#` 开头是注释，
 * 不分大小写按原样找。词表放在不进 Git 的 `运行数据/私人词.txt`（环境变量 FENG_PRIVATE_WORDS 可指别处），
 * 只在本机生效；没有这个文件就不查。词表本身绝不进仓库，报错时也不把命中的字印出来。
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function loadPrivateWords(env = process.env) {
  const file =
    typeof env.FENG_PRIVATE_WORDS === 'string' && env.FENG_PRIVATE_WORDS !== ''
      ? env.FENG_PRIVATE_WORDS
      : join(SCRIPT_ROOT, '运行数据', '私人词.txt');
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim().toLowerCase())
    .filter((word) => word.length >= 2 && !word.startsWith('#'));
}

function isAllowedImagePath(relPath) {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//u, '');
  return ALLOWED_IMAGE_PREFIXES.some(
    (prefix) => normalized.startsWith(prefix) || normalized.includes(`/${prefix}`),
  );
}

/** 一行里的问题说明：先看私人工作区盘符路径，再看本机用户目录、私人词表、聊天原话摘录、个人隐私设定与敏感截图外链。 */
function lineProblem(line, userPattern, privateWords, allowChatQuote = false) {
  for (const match of line.matchAll(DRIVE_PATH)) {
    if (isPrivateDrivePath(match[0])) return '出现私人工作区路径';
  }
  if (userPattern !== undefined && userPattern.test(line)) return '出现本机用户目录';
  if (privateWords.length > 0) {
    const lower = line.toLowerCase();
    if (privateWords.some((word) => lower.includes(word))) {
      return '出现本机私人词表里的字（名字、邮箱、账号这类，测试数据改用「某人」「example.com」占位）';
    }
  }
  if (!allowChatQuote && USER_CHAT_QUOTE_PATTERN.test(line)) {
    return '出现用户聊天原话摘录（公开仓库只写客观工程说明，不放聊天原话和对话记录）';
  }
  if (PRIVATE_PROFILE_PATTERN.test(line)) {
    return '出现不应写入公开仓库的个人隐私设定';
  }
  if (GITHUB_ATTACHMENT_URL_PATTERN.test(line) || LOCAL_UPLOAD_CACHE_PATTERN.test(line)) {
    return '出现未受控的评论附件图片链接或本机对话截图路径（严禁往公开仓库贴入对话或网页截图）';
  }
  return undefined;
}

function walk(dir, found) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const target = join(dir, entry.name);
    // 链接不跟进去：开发时 apps/风/技能 里指回自己记忆仓库的技能是链接，不是公开源码；风自带的「改风」是真文件夹，照查。
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(target, found);
    } else if (SOURCE_FILE.test(entry.name) || IMAGE_FILE.test(entry.name)) {
      found.push(target);
    }
  }
  return found;
}

/**
 * 返回「文件:行: 说明」，只看公开源码，不看依赖、产物和运行数据；username 默认取本机用户名，
 * privateWords 默认读本机私人词表（loadPrivateWords），测试都可注入。
 */
export function privatePathProblems(
  repoRoot,
  username = userInfo().username,
  privateWords = loadPrivateWords(),
) {
  const problems = [];
  const userPattern = localUserPattern(username);
  for (const file of walk(repoRoot, [])) {
    const rel = relative(repoRoot, file).split(sep).join('/');
    if (IMAGE_FILE.test(rel)) {
      if (!isAllowedImagePath(rel)) {
        problems.push(
          `${rel}:1: 非白名单目录禁止放入图片文件（防止误传聊天或桌面截图；如确为脱敏软件图标或测试基线，请经确认后放入受控目录）`,
        );
      }
      continue;
    }
    const allowChatQuote = CHAT_QUOTE_EXEMPT_FILES.has(rel);
    const lines = readFileSync(file, 'utf8').split(/\r?\n/u);
    lines.forEach((line, index) => {
      const problem = lineProblem(line, userPattern, privateWords, allowChatQuote);
      if (problem !== undefined) {
        problems.push(`${rel}:${index + 1}: ${problem}`);
      }
    });
  }
  return problems;
}

/** 只查给定文件（提交钩子按 lint-staged 传进的暂存文件查），检测规则和全仓库一致；username、privateWords 同上。 */
export function privatePathProblemsInFiles(
  files,
  username = userInfo().username,
  privateWords = loadPrivateWords(),
) {
  const problems = [];
  const userPattern = localUserPattern(username);
  for (const file of files) {
    const parts = file.split(/[\\/]+/u);
    if (parts.some((part) => SKIP_DIRS.has(part))) continue;
    const base = parts[parts.length - 1];
    const normalized = file.replace(/\\/g, '/');
    if (IMAGE_FILE.test(base)) {
      if (!isAllowedImagePath(normalized)) {
        problems.push(
          `${normalized}:1: 非白名单目录禁止放入图片文件（防止误传聊天或桌面截图；如确为脱敏软件图标或测试基线，请经确认后放入受控目录）`,
        );
      }
      continue;
    }
    if (!SOURCE_FILE.test(base)) continue;
    const allowChatQuote = [...CHAT_QUOTE_EXEMPT_FILES].some(
      (exempt) => normalized === exempt || normalized.endsWith(`/${exempt}`),
    );
    let lines;
    try {
      lines = readFileSync(file, 'utf8').split(/\r?\n/u);
    } catch {
      continue;
    }
    lines.forEach((line, index) => {
      const problem = lineProblem(line, userPattern, privateWords, allowChatQuote);
      if (problem !== undefined) {
        problems.push(`${normalized}:${index + 1}: ${problem}`);
      }
    });
  }
  return problems;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const problems =
    args[0] === '--files'
      ? privatePathProblemsInFiles(args.slice(1))
      : privatePathProblems(args[0] ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    console.error(`私人路径检查没过：${problems.length} 处；夹具请改用通用路径。`);
    process.exit(1);
  }
}

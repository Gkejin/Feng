import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 公开源码里不许出现维护者私人工作区的盘符路径。只认带盘符的路径，
// 「工作库根目录」这类普通变量名不算；测试夹具统一用 D:/repo、D:/workspace 这类通用路径。
const PRIVATE_PARTS = ['工作库', 'Ai项目', 'Ai-Memory'];
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|md|json|html|css|ya?ml)$/u;
const DRIVE_PATH = /[A-Za-z]:[\\/]+[^\s'"`<>]+/gu;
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
    } else if (SOURCE_FILE.test(entry.name)) {
      found.push(target);
    }
  }
  return found;
}

/** 返回「文件:行: 说明」，只看公开源码，不看依赖、产物和运行数据。 */
export function privatePathProblems(repoRoot) {
  const problems = [];
  for (const file of walk(repoRoot, [])) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/u);
    lines.forEach((line, index) => {
      for (const match of line.matchAll(DRIVE_PATH)) {
        if (isPrivateDrivePath(match[0])) {
          problems.push(
            `${relative(repoRoot, file).split(sep).join('/')}:${index + 1}: 出现私人工作区路径`,
          );
          break;
        }
      }
    });
  }
  return problems;
}

/** 只查给定文件（提交钩子按 lint-staged 传进的暂存文件查），检测规则和全仓库一致。 */
export function privatePathProblemsInFiles(files) {
  const problems = [];
  for (const file of files) {
    const parts = file.split(/[\\/]+/u);
    if (parts.some((part) => SKIP_DIRS.has(part))) continue;
    if (!SOURCE_FILE.test(parts[parts.length - 1])) continue;
    let lines;
    try {
      lines = readFileSync(file, 'utf8').split(/\r?\n/u);
    } catch {
      continue;
    }
    lines.forEach((line, index) => {
      for (const match of line.matchAll(DRIVE_PATH)) {
        if (isPrivateDrivePath(match[0])) {
          problems.push(`${file.replace(/\\/g, '/')}:${index + 1}: 出现私人工作区路径`);
          break;
        }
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

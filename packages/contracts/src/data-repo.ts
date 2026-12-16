/**
 * 风的用户数据仓库（走查 104）：Git 仓库的根在「数据」这一层，一个私有仓库同时装「我的」和「设置」。
 * 缓存、运行、密钥、数据库临时文件、旧备份不进历史；提交前先把 settings.db 的日志并回数据库。
 * 外壳生成空白记忆、记忆插件上传远程都按这一份规矩办，规矩只在这里定一次。
 */

/** 数据仓库要装的两块；「缓存」「运行」删了能再生成，不进仓库。 */
export const DATA_REPO_TRACKED_DIRS = ['我的', '设置'] as const;

/**
 * 数据仓库根上的 .gitignore 里必须有的几行（顺序就是写进去的顺序）。
 * 用户自己已经写了 .gitignore 的，只把缺的补在末尾，不改动原来的行。
 */
export const DATA_REPO_IGNORE_LINES: readonly string[] = Object.freeze([
  // 删了能再生成的、跑起来才有的
  '/缓存/',
  '/运行/',
  '/临时/',
  // 密钥和旧备份
  '/设置/密钥/',
  '/设置/备份/',
  // 数据库的临时文件：提交前风先把日志并回数据库，这些只是运行时的
  '*.db-wal',
  '*.db-shm',
  '*.db-journal',
  '*.lock',
  '*.tmp',
  // 嵌在里面的别的仓库：派活的工作副本、旧版记忆远程同步的工作目录
  '/设置/插件数据/worktrees/工作副本/',
  '/设置/插件数据/memory/远程记忆仓库/',
  'node_modules/',
  // 凭据
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  '.token',
  'credentials*.json',
  '*口令*',
  '*密码*',
  '*凭据*',
  '*secret*',
  '*credential*',
]);

const IGNORE_HEADER =
  '# 风的用户数据仓库：「我的」和「设置」进历史；缓存、运行、密钥、数据库临时文件、旧备份不进。';

/** 新建数据仓库时写的整份 .gitignore。 */
export const DATA_REPO_GITIGNORE = `${IGNORE_HEADER}\n${DATA_REPO_IGNORE_LINES.join('\n')}\n`;

/** 已有的 .gitignore 里还缺哪几行（按去掉首尾空白后的整行比，注释不算）。 */
export function missingDataRepoIgnoreLines(existing: string): string[] {
  const have = new Set(
    String(existing)
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#')),
  );
  return DATA_REPO_IGNORE_LINES.filter((line) => !have.has(line));
}

/**
 * 把缺的行补到已有 .gitignore 末尾；一行都不缺就回 null（不用写）。
 * 原来的内容一个字都不改，补的几行前面加一句说明。
 */
export function mergeDataRepoGitignore(existing: string): string | null {
  const missing = missingDataRepoIgnoreLines(existing);
  if (missing.length === 0) return null;
  const base = String(existing);
  const joint = base === '' || base.endsWith('\n') ? base : `${base}\n`;
  return `${joint}${joint === '' ? '' : '\n'}# 风补上的：数据仓库不该进历史的东西\n${missing.join('\n')}\n`;
}

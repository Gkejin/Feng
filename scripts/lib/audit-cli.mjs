/**
 * M13 安全补项 1：audit:verify / audit:export 两条命令共用的小工具。
 *
 * 数据库默认位置的算法必须和应用一致，所以这里照 apps/shell/src/data-root.ts 的
 * resolveRuntimeDataDirs 抄一遍规则：
 *   1. 设了 FENG_DATA_DIR（测试与 e2e）→ 整个布局压进那一个目录；
 *   2. 否则开发态用仓库根下的 运行数据\，打包态用 exe 旁的 数据\；程序生成的东西都在它下面的 缓存\ 里。
 * 设置库文件名固定是 settings.db（apps/base/src/main.ts 里 join(dirs.settings, 'settings.db')），
 * 所以设置子目录下的 settings.db 就是审计表所在的库。
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 开发时的运行数据根目录名，与 apps/shell/src/data-root.ts 的 DEV_DATA_ROOT_NAME 一致。 */
const DEV_DATA_ROOT_NAME = '运行数据';
/** 缓存目录名，与 apps/shell/src/data-root.ts 的 CACHE_DIR_NAME 一致。 */
const CACHE_DIR_NAME = '缓存';
/** 设置子目录名，与 apps/shell/src/data-root.ts 的 DATA_SUBDIR_NAMES.settings 一致。 */
const SETTINGS_SUBDIR_NAME = '设置';
/** 设置库文件名，与 apps/base/src/main.ts 一致。 */
const SETTINGS_DB_NAME = 'settings.db';

/** 仓库根目录：本文件在 <仓库>/scripts/lib/ 下。 */
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const USAGE = {
  verify: 'node scripts/audit-verify.mjs [--db <数据库路径>]',
  export: 'node scripts/audit-export.mjs [--db <数据库路径>] [--out <导出文件>]',
};

/**
 * 应用默认的设置库路径；设了 FENG_DATA_DIR 时压进那个目录。
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
export function resolveDefaultDbPath(env = process.env) {
  const override = env['FENG_DATA_DIR'];
  if (override !== undefined && override.trim() !== '') {
    return join(override, SETTINGS_DB_NAME);
  }
  return join(
    REPO_ROOT,
    DEV_DATA_ROOT_NAME,
    CACHE_DIR_NAME,
    SETTINGS_SUBDIR_NAME,
    SETTINGS_DB_NAME,
  );
}

/**
 * 解析 `--名字 值` 形式的参数；不认识的参数或漏了值直接报错退出，免得当成默认值静默跑。
 * @param {readonly string[]} argv
 * @param {readonly string[]} names
 * @param {'verify' | 'export'} command
 * @returns {Record<string, string>}
 */
export function parseArgs(argv, names, command) {
  /** @type {Record<string, string>} */
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) {
      throw new Error(`看不懂的参数：${token}\n用法：${USAGE[command]}`);
    }
    const name = token.slice(2);
    if (!names.includes(name)) {
      throw new Error(`不支持的参数：${token}\n用法：${USAGE[command]}`);
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`参数 ${token} 后面少了值\n用法：${USAGE[command]}`);
    }
    parsed[name] = value;
    index += 1;
  }
  return parsed;
}

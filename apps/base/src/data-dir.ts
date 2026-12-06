import { dirname, join } from 'node:path';
import { AppError } from '@feng/contracts';

const DATA_DIR_FLAG = '--data-dir';
const SETTINGS_DIR_FLAG = '--settings-dir';
const PLUGIN_DATA_DIR_FLAG = '--plugin-data-dir';
const PROGRAM_ROOT_FLAG = '--program-root';
const STANDALONE_FLAG = '--standalone';

/** 运行时文件所在的子目录；放在数据根目录下，按数据文件夹隔离。 */
export const RUNTIME_DIR_NAME = '运行';
/** 基座地址文件名：别的进程照它找到这一趟起的基座。 */
export const RUNTIME_ADDRESS_FILE_NAME = '基座地址.json';

/**
 * 独立启动：没有窗口壳经 parentPort 收握手，基座自己起服务、把端口和令牌写进运行时文件。
 * 只在命令行里认这个开关，值不跟在后面。
 */
export function isStandaloneLaunch(argv: readonly string[]): boolean {
  return argv.includes(STANDALONE_FLAG);
}

/** 运行时地址文件：数据文件夹/运行/基座地址.json。 */
export function runtimeAddressPath(dataRoot: string): string {
  return join(dataRoot, RUNTIME_DIR_NAME, RUNTIME_ADDRESS_FILE_NAME);
}

/** 数据目录由窗口壳算好后随启动参数传进来：基座在 utilityProcess 里拿不到 app.getPath。 */
export interface BaseDataDirs {
  /** 数据根目录。 */
  readonly root: string;
  /** 设置库与设置快照所在目录。 */
  readonly settings: string;
  /** 插件运行期数据根目录，下面按插件编号再分一层。 */
  readonly pluginData: string;
}

/**
 * 读一个带值的开关：两段式 `--flag 值` 与等号式 `--flag=值` 都认。
 * 值去掉首尾空格；空值或以 `-` 开头的（其实是下一个开关）当没给，交给调用方按缺参处理。
 */
function readFlag(argv: readonly string[], flag: string): string | undefined {
  const equalPrefix = `${flag}=`;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    let raw: string | undefined;
    if (arg === flag) {
      raw = argv[index + 1];
    } else if (arg.startsWith(equalPrefix)) {
      raw = arg.slice(equalPrefix.length);
    }
    if (raw === undefined) {
      continue;
    }
    const value = raw.trim();
    return value === '' || value.startsWith('-') ? undefined : value;
  }
  return undefined;
}

export function resolveDataDirs(argv: readonly string[]): BaseDataDirs {
  const root = readFlag(argv, DATA_DIR_FLAG);
  if (root === undefined) {
    throw new AppError('data-dir-missing', '基座没拿到数据目录参数，命令行里要有 --data-dir');
  }
  // 设置与插件数据目录也由窗口壳一起传下来；没传就退化用数据根目录，不自己算用户目录。
  return {
    root,
    settings: readFlag(argv, SETTINGS_DIR_FLAG) ?? root,
    pluginData: readFlag(argv, PLUGIN_DATA_DIR_FLAG) ?? root,
  };
}

/**
 * 基座对外认的「数据文件夹」：FENG_DATA_DIR 是用户看到的那层（生产态比 --data-dir 高一层「缓存」），
 * 没给就退回 --data-dir。管道名和给客户端的地址文件都按它算，和 MCP、命令行同一口径。
 */
export function baseDataFolder(argv: readonly string[], env: NodeJS.ProcessEnv): string {
  const override = (env['FENG_DATA_DIR'] ?? '').trim();
  return override === '' ? resolveDataDirs(argv).root : override;
}

/**
 * 程序文件夹：打包后是 exe 所在文件夹，开发时是仓库根目录，由窗口壳经 --program-root 传下来。
 * 外部路径换了盘符要按它所在的盘解析；没传就按壳的布局倒推：基座收到的数据根目录是数据文件夹下的「缓存」，
 * 程序文件夹在它上两层。
 */
export function resolveProgramRoot(argv: readonly string[], dataRoot: string): string {
  return readFlag(argv, PROGRAM_ROOT_FLAG) ?? dirname(dirname(dataRoot));
}

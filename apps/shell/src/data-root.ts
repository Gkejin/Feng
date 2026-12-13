import { join } from 'node:path';
import { dataDirOverride, dataRootFromArgs } from './data-dir';
import { portableRootOf } from './portable-layout';

/** 打包后的数据文件夹名：在便携根目录下，和「程序」文件夹并排，跟着应用走。 */
export const PACKAGED_DATA_ROOT_NAME = '数据';
/** 开发时的数据文件夹名：放在仓库根目录下，跟着代码走。 */
export const DEV_DATA_ROOT_NAME = '运行数据';
/**
 * 数据文件夹分三块，分法只看「删了能不能再生成」：
 * 「我的」放用户自己的东西（规则、记忆、项目资料），程序不往里写；唯一的例外是 Gemini 连接器的回答——按规格默认存 我的/Gemini，它的口令和配对仍留在 设置/插件数据/gemini-bridge；
 * 「设置」放程序管着、删了就回不来的：设置和聊天记录的数据库、派活配置、风执行器的配置和会话、密钥、插件数据；
 * 「缓存」只放删了能再生成的：界面缓存、日志、崩溃转储、便携状态。
 */
export const SETTINGS_DIR_NAME = '设置';
export const CACHE_DIR_NAME = '缓存';

/** 两块下面的子目录名，全项目只在这里定一次。 */
export const DATA_SUBDIR_NAMES = {
  /** 设置下：插件运行期数据，下面按插件编号再分一层。 */
  pluginData: '插件数据',
  /** 设置下：风执行器的家（FENG_HOME）。 */
  fengHome: '风',
  /** 缓存下：Electron 的 userData 与 sessionData。 */
  app: '应用',
  /** 缓存下：日志。 */
  logs: '日志',
  /** 缓存下：崩溃转储。 */
  crashDumps: '崩溃转储',
  /** 缓存下：图片搜索的持久索引（宽高、主色、缩略图），删了能重建。 */
  knowledgeIndex: '知识索引',
} as const;

export interface DataRootOptions {
  /** 是否已打包：打包后数据文件夹跟 exe 走。 */
  readonly isPackaged: boolean;
  /** 打包后：exe 所在文件夹。 */
  readonly exeDir: string;
  /** 开发时：仓库根目录。 */
  readonly devRepoRoot: string;
}

/**
 * 数据文件夹只在这一处算：打包后主程序在「程序」文件夹里时，数据在上一级的 数据\，和「程序」并排；
 * 主程序不在「程序」里（直接解压出来的一层文件夹）时，数据在 exe 旁边；开发时放在仓库根目录下的 运行数据\。
 */
export function resolveDataRoot(options: DataRootOptions): string {
  if (!options.isPackaged) return join(options.devRepoRoot, DEV_DATA_ROOT_NAME);
  return join(portableRootOf(options.exeDir) ?? options.exeDir, PACKAGED_DATA_ROOT_NAME);
}

export interface DataDirs {
  /** 数据文件夹：设置页「数据在哪」写的就是它，用户自己的「我的」也在它下面。 */
  readonly folder: string;
  /** 删了就回不来的程序数据都在这里。 */
  readonly settings: string;
  readonly pluginData: string;
  readonly fengHome: string;
  /** 删了能再生成的都在这里。 */
  readonly cache: string;
  readonly app: string;
  readonly logs: string;
  readonly crashDumps: string;
  readonly knowledgeIndex: string;
}

/** 数据文件夹下面的各层子目录，名字只在上面这一处定。 */
export function resolveDataDirs(folder: string): DataDirs {
  const settings = join(folder, SETTINGS_DIR_NAME);
  const cache = join(folder, CACHE_DIR_NAME);
  return {
    folder,
    settings,
    pluginData: join(settings, DATA_SUBDIR_NAMES.pluginData),
    fengHome: join(settings, DATA_SUBDIR_NAMES.fengHome),
    cache,
    app: join(cache, DATA_SUBDIR_NAMES.app),
    logs: join(cache, DATA_SUBDIR_NAMES.logs),
    crashDumps: join(cache, DATA_SUBDIR_NAMES.crashDumps),
    knowledgeIndex: join(cache, DATA_SUBDIR_NAMES.knowledgeIndex),
  };
}

/**
 * 本次运行实际用的数据目录：
 * 设置了 FENG_DATA_DIR（测试与 e2e）时，整个布局压进这一个临时目录，
 * 不碰真实的数据文件夹；挡板上换过数据目录时用带进来的那个；否则按打包与否算出数据文件夹，再分出各层子目录。
 */
export function resolveRuntimeDataDirs(
  env: NodeJS.ProcessEnv,
  platform: DataRootOptions,
  argv: readonly string[] = [],
): DataDirs {
  const override = dataDirOverride(env);
  if (override !== null) {
    return {
      folder: override,
      settings: override,
      pluginData: override,
      fengHome: join(override, DATA_SUBDIR_NAMES.fengHome),
      cache: override,
      app: override,
      logs: override,
      crashDumps: override,
      knowledgeIndex: override,
    };
  }
  return resolveDataDirs(dataRootFromArgs(argv) ?? resolveDataRoot(platform));
}

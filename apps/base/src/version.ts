import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 外壳起基座时用 electron.app.getVersion() 放进这个变量：发布版里基座在 asar 里，读文件不一定成，版本先问外壳。 */
export const APP_VERSION_ENV_KEY = 'FENG_APP_VERSION';

/** 一路都找不到版本时的开发占位：不挡启动，但窗口认不出旧后台。 */
export const DEV_VERSION = '0.0.0-dev';

/** 根目录 package.json 是整仓唯一版本号：换版后握手和地址文件都跟着变，窗口认得出旧后台。 */
function readManifestVersion(manifestPath: string): string | null {
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: unknown };
    if (typeof manifest.version !== 'string') {
      return null;
    }
    const version = manifest.version.trim();
    return version === '' ? null : version;
  } catch {
    return null;
  }
}

/**
 * 发布版里根 package.json 的实际位置：electron-builder 按 build.files 里的 "package.json" 把它放在 asar 根，
 * 基座入口是 <resources>/app.asar/apps/base/dist/main.js，而基座进程的 process.resourcesPath 就是 <…>/resources。
 */
export function packagedManifestPath(resourcesPath: string): string {
  return join(resourcesPath, 'app.asar', 'package.json');
}

/** 单测里跑在普通 Node 上，没有 Electron 的 process.resourcesPath，读不到按空串算。 */
function currentResourcesPath(): string {
  const value = (process as NodeJS.Process & { resourcesPath?: unknown }).resourcesPath;
  return typeof value === 'string' ? value : '';
}

export interface VersionSources {
  readonly env?: NodeJS.ProcessEnv;
  readonly resourcesPath?: string;
  /** 仓库里的根 package.json：源码在 apps/base/src、编译产物在 apps/base/dist，往上三级都是仓库根。 */
  readonly repoManifestPath?: string;
}

/** 版本按顺序取：外壳给的 → 发布版 asar 里的 → 仓库里的 → 开发占位。 */
export function resolveBaseVersion(sources: VersionSources = {}): string {
  const env = sources.env ?? process.env;
  const fromShell = env[APP_VERSION_ENV_KEY];
  if (typeof fromShell === 'string' && fromShell.trim() !== '') {
    return fromShell.trim();
  }
  const resourcesPath = sources.resourcesPath ?? currentResourcesPath();
  if (resourcesPath !== '') {
    const packaged = readManifestVersion(packagedManifestPath(resourcesPath));
    if (packaged !== null) {
      return packaged;
    }
  }
  const repoManifestPath = sources.repoManifestPath ?? join(__dirname, '../../../package.json');
  return readManifestVersion(repoManifestPath) ?? DEV_VERSION;
}

export const BASE_VERSION = resolveBaseVersion();

import { createHotReloader, type HotReloader, type HotReloadOptions } from './hmr';

/** 打包版插件产物的根目录：发布脚本和窗口壳在打包版里经这个环境变量传给基座。 */
export const BUNDLE_ROOT_ENV_KEY = 'FENG_BUNDLE_ROOT';

/**
 * 读打包版产物根目录：非空才认，空串和没设一样，都按开发版装源码、开热重载。
 */
export function resolveBundleRoot(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env[BUNDLE_ROOT_ENV_KEY];
  if (raw === undefined) {
    return '';
  }
  const trimmed = raw.trim();
  return trimmed === '' ? '' : trimmed;
}

export interface HotReloaderStartOptions extends HotReloadOptions {
  /** loader.hotReload：装产物时是 false，这时不盯源码。 */
  readonly hotReload: boolean;
}

/**
 * 打包版装的是 build/bundle 里的产物，改源码不该动跑着的产物：
 * loader 说不用盯源码（hotReload 为 false）时就不起热重载监听。
 */
export function startHotReloader(options: HotReloaderStartOptions): HotReloader | null {
  if (!options.hotReload) {
    return null;
  }
  return createHotReloader(options);
}

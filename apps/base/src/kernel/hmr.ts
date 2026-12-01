import { join, relative, sep } from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { pluginChangeKind, type PluginChangeKind } from '@feng/contracts';

export interface HotReloader {
  readonly ready: Promise<void>;
  close(): Promise<void>;
}

export interface HotReloadOptions {
  readonly pluginsDir: string;
  readonly onPluginChanged: (pluginId: string, file: string, kind: PluginChangeKind) => void;
}

/** 盯插件源码目录和运行产物目录，其它文件变动不该触发重建。 */
function parsePluginPath(
  pluginsDir: string,
  file: string,
): { id: string; relativeFile: string } | null {
  const relativePath = relative(pluginsDir, file);
  if (relativePath === '' || relativePath.startsWith(`..${sep}`) || relativePath === '..') {
    return null;
  }
  const segments = relativePath.split(sep);
  const pluginId = segments[0];
  if (pluginId === undefined || segments.length < 3) {
    return null;
  }
  const folder = segments[1] === 'dist' ? segments[2] : segments[1];
  if (folder !== 'server' && folder !== 'client') {
    return null;
  }
  return { id: pluginId, relativeFile: segments.slice(1).join('/') };
}

export function createHotReloader(options: HotReloadOptions): HotReloader {
  const watcher: FSWatcher = watch(join(options.pluginsDir), {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 50, pollInterval: 10 },
    // 插件写自己的运行日志不该把插件重载一遍，否则定时器会被反复重启。
    // 依赖目录不看：pnpm 的 node_modules 是链接，跟进去要扫几万个文件，基座启动时光等它就花 6～10 秒
    // （2026-12-01 量的），而插件只认 server、client 底下的改动。
    ignored: (path: string) => path.endsWith('.log') || /[\\/]node_modules([\\/]|$)/.test(path),
    followSymlinks: false,
  });
  const report = (file: string): void => {
    const parsed = parsePluginPath(options.pluginsDir, file);
    if (parsed === null) {
      return;
    }
    const kind = pluginChangeKind(parsed.relativeFile);
    if (kind === null) {
      return;
    }
    options.onPluginChanged(parsed.id, parsed.relativeFile, kind);
  };
  watcher.on('change', report).on('add', report).on('unlink', report);
  const ready = new Promise<void>((resolve) => {
    watcher.once('ready', () => resolve());
  });
  return {
    ready,
    close: async () => {
      await watcher.close();
    },
  };
}

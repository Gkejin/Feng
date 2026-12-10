import { existsSync } from 'node:fs';
import { basename, resolve, sep } from 'node:path';
import type { PluginCatalogEntry, PluginClientEntry, PluginManifest } from '@feng/contracts';

const PLUGIN_ID = /^[A-Za-z0-9_-]+$/;

export interface PluginRouteOptions {
  readonly allowSourceFallback?: boolean;
  /**
   * 数据文件夹里的插件（风改自己）不在程序的插件目录里：按编号给出它的文件夹。它们没有构建这一步，
   * 界面文件直接放在 client/ 下，所以总是允许从 client/ 取。
   */
  readonly userPluginDirOf?: (pluginId: string) => string | undefined;
}

/** 文件名段里出现盘符冒号（`C:`）时，Windows 的 path.resolve 会跳到那个盘的根，跳出插件目录。 */
function isUnsafeSegment(segment: string): boolean {
  return segment === '.' || segment === '..' || segment.includes('\\') || segment.includes(':');
}

/** 结果必须还落在 root 里面，越界就当作没这条路径。 */
function withinDir(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + sep);
}

export function resolvePluginClientFile(
  pluginsDir: string,
  pathname: string,
  options: PluginRouteOptions = {},
): string | null {
  if (
    pathname.includes('..') ||
    /%2e/i.test(pathname) ||
    pathname.includes('\\') ||
    /%5c/i.test(pathname) ||
    pathname.includes('\0') ||
    /%00/i.test(pathname)
  ) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const segments = decoded.split('/').filter((segment) => segment !== '');
  const prefix = segments[0];
  const pluginId = segments[1];
  const folder = segments[2];
  const files = segments.slice(3);
  if (
    prefix !== 'plugins' ||
    pluginId === undefined ||
    !PLUGIN_ID.test(pluginId) ||
    folder !== 'client' ||
    files.length === 0 ||
    files.some((segment) => isUnsafeSegment(segment))
  ) {
    return null;
  }

  const userDir = options.userPluginDirOf?.(pluginId);
  const pluginDir = userDir ?? resolve(pluginsDir, pluginId);
  const distRoot = resolve(pluginDir, 'dist', 'client');
  const distFile = resolve(distRoot, ...files);
  if (withinDir(distRoot, distFile) && existsSync(distFile)) {
    return distFile;
  }
  // 生产构建只供 dist/client；探针一类的源码资源只有开发开关打开时才回落。数据文件夹里的插件没有构建，直接取 client/。
  if (options.allowSourceFallback !== true && userDir === undefined) {
    return null;
  }
  const sourceRoot = resolve(pluginDir, 'client');
  const sourceFile = resolve(sourceRoot, ...files);
  return withinDir(sourceRoot, sourceFile) ? sourceFile : null;
}

/** 目录那行比契约多带一个 installed，表示这次启动里装没装着；老调用不传已装清单时保持原输出。 */
type PluginCatalogRow = PluginCatalogEntry & { readonly installed?: boolean };

/**
 * 列出传进来的全部插件（含这次启动档位下关掉的），并算出它们硬依赖的别的插件：
 * requires 每项写成「插件编号:服务名」，冒号前是某个插件的编号、那个插件的 provides 含冒号后的服务名，才算依赖它；optional 不算。
 * 传了已装编号集合时，每行带上 installed；清单写了 summary 就带上一句说明，没写就没有 summary 这个键；
 * 清单写了 category 就带上分类，没写就没有 category 这个键。
 */
export function pluginCatalog(
  manifests: readonly PluginManifest[],
  installedPluginIds?: ReadonlySet<string>,
): PluginCatalogRow[] {
  const providesOf = new Map<string, readonly string[]>(
    manifests.map((manifest) => [manifest.id, manifest.provides]),
  );
  return manifests.map((manifest) => {
    const requires: string[] = [];
    for (const service of manifest.requires) {
      const at = service.indexOf(':');
      if (at <= 0) {
        continue;
      }
      const providerId = service.slice(0, at);
      const serviceName = service.slice(at + 1);
      if (providerId === manifest.id || requires.includes(providerId)) {
        continue;
      }
      if (!(providesOf.get(providerId)?.includes(serviceName) ?? false)) {
        continue;
      }
      requires.push(providerId);
    }
    return {
      pluginId: manifest.id,
      title: manifest.title,
      requires,
      ...(installedPluginIds === undefined
        ? {}
        : { installed: installedPluginIds.has(manifest.id) }),
      ...(manifest.summary === undefined || manifest.summary === ''
        ? {}
        : { summary: manifest.summary }),
      ...(manifest.category === undefined || manifest.category === ''
        ? {}
        : { category: manifest.category }),
    };
  });
}

export function pluginClientEntries(manifests: readonly PluginManifest[]): PluginClientEntry[] {
  return manifests
    .filter((manifest) => manifest.client !== '')
    .map((manifest) => ({
      pluginId: manifest.id,
      title: manifest.title,
      url: `/plugins/${manifest.id}/client/${basename(manifest.client)}`,
    }));
}

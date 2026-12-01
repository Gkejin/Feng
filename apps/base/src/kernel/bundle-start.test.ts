import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Kernel } from './index';
import { BUNDLE_ROOT_ENV_KEY, resolveBundleRoot, startHotReloader } from './bundle-start';
import { createPluginLoader } from './loader';
import { createKernel } from './index';
import { createKernelServices } from './services';

let pluginDataDir: string;
let kernel: Kernel;

beforeAll(async () => {
  pluginDataDir = await mkdtemp(join(tmpdir(), 'bundle-root-env-data-'));
  kernel = await createKernel();
});

afterAll(async () => {
  await kernel.dispose();
  await rm(pluginDataDir, { recursive: true, force: true });
});

describe('读打包版产物根目录', () => {
  it('设了 FENG_BUNDLE_ROOT 就取到它', () => {
    expect(resolveBundleRoot({ [BUNDLE_ROOT_ENV_KEY]: 'D:\\app\\build' })).toBe('D:\\app\\build');
  });

  it('没设、空串、全是空白都当没给，照旧走源码', () => {
    expect(resolveBundleRoot({})).toBe('');
    expect(resolveBundleRoot({ [BUNDLE_ROOT_ENV_KEY]: '' })).toBe('');
    expect(resolveBundleRoot({ [BUNDLE_ROOT_ENV_KEY]: '   ' })).toBe('');
  });

  it('值两边的空白不算路径的一部分', () => {
    expect(resolveBundleRoot({ [BUNDLE_ROOT_ENV_KEY]: '  D:\\app\\build  ' })).toBe(
      'D:\\app\\build',
    );
  });
});

describe('接上 loader 和热重载', () => {
  /** 照 main.ts 的接法：环境变量读出来的值直接交给 loader，是否起监听看 loader.hotReload。 */
  function wire(env: NodeJS.ProcessEnv, root: string) {
    const bundleRoot = resolveBundleRoot(env);
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir: join(root, 'plugins'),
      pluginDataDir,
      slots: createKernelServices().slots,
      bundleRoot,
    });
    const reloader = startHotReloader({
      hotReload: loader.hotReload,
      pluginsDir: join(root, 'plugins'),
      onPluginChanged: () => undefined,
    });
    return { bundleRoot, loader, reloader };
  }

  it('设了 FENG_BUNDLE_ROOT：loader 拿到产物目录，不起热重载', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bundle-root-env-hit-'));
    const bundleDir = join(root, 'build');
    try {
      const { bundleRoot, loader, reloader } = wire({ [BUNDLE_ROOT_ENV_KEY]: bundleDir }, root);
      expect(bundleRoot).toBe(bundleDir);
      // loader 真的按这个值装产物：hotReload 关掉，监听也就不起。
      expect(loader.hotReload).toBe(false);
      expect(reloader).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('没设 FENG_BUNDLE_ROOT：loader 照旧装源码，热重载照旧起', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bundle-root-env-none-'));
    try {
      const { bundleRoot, loader, reloader } = wire({}, root);
      expect(bundleRoot).toBe('');
      expect(loader.hotReload).toBe(true);
      expect(reloader).not.toBeNull();
      await reloader?.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

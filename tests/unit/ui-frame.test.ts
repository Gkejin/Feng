import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKernel } from '../../apps/base/src/kernel';
import { createPluginLoader, scanPluginManifests } from '../../apps/base/src/kernel/loader';
import { createKernelServices } from '../../apps/base/src/kernel/services';
import { createHiddenPanelRetainer } from '../../apps/ui/src/panel-lifecycle';

const pluginsDir = fileURLToPath(new URL('../../plugins/', import.meta.url));
// 插件运行数据目录：真实布局下由窗口壳经基座传下来，单测里给一个临时目录。
const pluginDataDir = mkdtempSync(join(tmpdir(), 'assistant-plugin-data-'));
// 运行模式开关：壳按打包与否显式给的源码回落开关，开发态为 '1'、正式运行为 '0'。
const SOURCE_CLIENT_ENV_KEY = 'FENG_ALLOW_SOURCE_CLIENT';
const originalSourceClient = process.env[SOURCE_CLIENT_ENV_KEY];

interface ParentWindow {
  postMessage(message: unknown, origin: string): void;
}

interface PanelBridgeSdk {
  parseSlotKind(kind: string): string | null;
  createPanelBridge(options: {
    win: unknown;
    onTheme?: (theme: string, style: string, packageId?: string) => void;
    onWidth?: (width: number) => void;
  }): () => void;
  reportResize(parent: ParentWindow, w: number, h: number): void;
  releaseFocus(parent: ParentWindow): void;
}

async function loadSdk(): Promise<PanelBridgeSdk> {
  return (await import(
    fileURLToPath(new URL('../../plugins/ui-frame/client/index.mjs', import.meta.url))
  )) as PanelBridgeSdk;
}

afterEach(() => {
  vi.useRealTimers();
  if (originalSourceClient === undefined) {
    delete process.env[SOURCE_CLIENT_ENV_KEY];
  } else {
    process.env[SOURCE_CLIENT_ENV_KEY] = originalSourceClient;
  }
});

describe('ui-frame 走真实内核路径', () => {
  it('按清单装载，三种落点声明可枚举、排序，卸载后归零', async () => {
    // 开发模式：壳给的源码回落开关为 '1'，示例插件挂进插槽。
    process.env[SOURCE_CLIENT_ENV_KEY] = '1';
    const kernel = await createKernel();
    const services = createKernelServices();
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir,
      pluginDataDir,
      slots: services.slots,
    });
    const manifests = await scanPluginManifests(pluginsDir);
    expect(manifests.map((manifest) => manifest.id)).toContain('ui-frame');

    const loaded = await loader.load(manifests, 'ui-frame');
    expect(loaded).not.toBeNull();
    const provided = (
      kernel.ctx as unknown as Record<
        string,
        { declarations: { slot: string; id: string }[] } | undefined
      >
    )['ui-frame:slots'];
    expect(provided?.declarations.map((item) => item.slot)).toEqual([
      'sidebar.panel',
      'settings.section',
      'chat.card',
    ]);
    expect(services.slots.count()).toBe(3);

    await loader.unload('ui-frame', '测试卸载');
    expect(await loader.resourceCounts('ui-frame')).toBeNull();
    expect(services.slots.count()).toBe(0);
    await kernel.dispose();
  });

  it('正式运行不挂示例落点：声明为空、插槽为零', async () => {
    // 正式运行：源码回落开关为 '0'，示例插件不挂进插槽。
    process.env[SOURCE_CLIENT_ENV_KEY] = '0';
    const kernel = await createKernel();
    const services = createKernelServices();
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir,
      pluginDataDir,
      slots: services.slots,
    });
    const manifests = await scanPluginManifests(pluginsDir);
    const loaded = await loader.load(manifests, 'ui-frame');
    expect(loaded).not.toBeNull();
    const provided = (
      kernel.ctx as unknown as Record<
        string,
        { declarations: { slot: string; id: string }[] } | undefined
      >
    )['ui-frame:slots'];
    expect(provided?.declarations).toEqual([]);
    expect(services.slots.count()).toBe(0);

    await loader.unload('ui-frame', '测试卸载');
    expect(await loader.resourceCounts('ui-frame')).toBeNull();
    expect(services.slots.count()).toBe(0);
    await kernel.dispose();
  });

  it('未知落点种类在进入声明表前就被挡下', async () => {
    const manifest = (await scanPluginManifests(pluginsDir)).find((item) => item.id === 'ui-frame');
    expect(manifest).toBeDefined();
    const sdk = await loadSdk();
    expect(sdk.parseSlotKind('chat.card')).toBe('chat.card');
    expect(sdk.parseSlotKind('not.a.slot')).toBeNull();
  });
});

describe('插件侧桥 SDK', () => {
  it('只经 postMessage 收主题与宽度，回发 resize/releaseFocus 用显式 origin', async () => {
    const sdk = await loadSdk();
    const posted: { message: unknown; targetOrigin: string }[] = [];
    const listeners: ((event: { origin: string; source: unknown; data: unknown }) => void)[] = [];
    const parent = {
      postMessage: (message: unknown, origin: string) =>
        posted.push({ message, targetOrigin: origin }),
    };
    const win = {
      parent,
      addEventListener: (
        _type: string,
        cb: (event: { origin: string; source: unknown; data: unknown }) => void,
      ) => listeners.push(cb),
      removeEventListener: () => undefined,
    };
    const onTheme = vi.fn();
    const onWidth = vi.fn();
    sdk.createPanelBridge({ win, onTheme, onWidth });

    for (const listener of listeners) {
      listener({
        origin: 'app://local',
        source: parent,
        data: { type: 'ui.theme', theme: 'dark', packageId: 'ink', style: '<style></style>' },
      });
      listener({
        origin: 'https://evil.test',
        source: parent,
        data: { type: 'ui.theme', theme: 'light' },
      });
      listener({ origin: 'app://local', source: parent, data: { type: 'ui.width', width: 320 } });
    }
    expect(onTheme).toHaveBeenCalledTimes(1);
    expect(onTheme).toHaveBeenCalledWith('dark', '<style></style>', 'ink');
    expect(onWidth).toHaveBeenCalledWith(320);

    sdk.reportResize(parent, 320, 180);
    sdk.releaseFocus(parent);
    expect(posted.map((item) => (item.message as { method: string }).method)).toEqual([
      'ui.resize',
      'ui.releaseFocus',
    ]);
    expect(posted[0]?.message).toMatchObject({ params: { w: 320, h: 180 } });
    expect(posted.every((item) => item.targetOrigin === '*')).toBe(true);
  });
});

describe('隐藏面板生命周期', () => {
  it('先保活，超时才销毁；期间重新显示会取消销毁', () => {
    vi.useFakeTimers();
    const destroy = vi.fn();
    const retainer = createHiddenPanelRetainer({ destroy, timeoutMs: 100 });
    retainer.hide();
    vi.advanceTimersByTime(50);
    retainer.show();
    vi.advanceTimersByTime(100);
    expect(destroy).not.toHaveBeenCalled();
    retainer.hide();
    vi.advanceTimersByTime(100);
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});

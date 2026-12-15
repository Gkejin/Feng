// 覆盖：速记小框（外壳）接真的随手记插件后端：外壳发的那条命令，插件真收下、真存进条目。
// 外壳自己的单测用固定回 ok 的假回执，测不出两边规矩对不上（复审 R14：只贴图不写字，插件拒、外壳删图）。
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import {
  createQuickMemoHost,
  EMPTY_TEXT,
  type QuickMemoWindow,
} from '../../apps/shell/src/quick-memo-window';

const serverUrl = new URL('../../plugins/quick-memo/server/index.mjs', import.meta.url).href;
const { default: applyQuickMemo } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => () => void;
};

const AREA = { x: 0, y: 0, width: 1920, height: 1040 };
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

let windowId = 1;
function fakeWindow(): QuickMemoWindow {
  const id = windowId++;
  let visible = false;
  return {
    isDestroyed: () => false,
    isVisible: () => visible,
    show: () => {
      visible = true;
    },
    showInactive: () => {
      visible = true;
    },
    hide: () => {
      visible = false;
    },
    focus: () => undefined,
    destroy: () => undefined,
    setPosition: () => undefined,
    getPosition: () => [0, 0],
    setAlwaysOnTop: () => undefined,
    setSkipTaskbar: () => undefined,
    getNativeWindowHandle: () => Buffer.alloc(8, id),
    loadURL: () => Promise.resolve(),
    on() {
      return this;
    },
    webContents: { id, isDestroyed: () => false, send: () => undefined },
  };
}

/** 外壳的速记底座和真插件后端接在一起：命令直送插件，插件的回执原路交回外壳。 */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'feng-quick-memo-capture-'));
  roots.push(root);
  const dataDir = join(root, '插件数据', 'quick-memo');
  const caps = createPluginCapabilities('quick-memo', { pluginDir: root, dataDir });
  const listeners = new Map<string, (payload: unknown) => void>();
  let host: ReturnType<typeof createQuickMemoHost> | null = null;
  const created: QuickMemoWindow[] = [];
  const ctx = {
    fs: (scope?: Parameters<typeof caps.fs>[0]) => caps.fs(scope),
    on: (type: string, listener: (payload: unknown) => void) => {
      listeners.set(type, listener);
      return () => listeners.delete(type);
    },
    emit: (type: string, payload: unknown) => {
      if (type === 'quick-memo/state') host?.acceptEvent(payload);
    },
    effect: (fn: () => (() => void) | void) => {
      fn();
    },
    reflect: { get: () => undefined },
  };
  const dispose = applyQuickMemo(ctx, { dataDir, now: () => 5_000 });
  host = createQuickMemoHost({
    createWindow: () => {
      const window = fakeWindow();
      created.push(window);
      return window;
    },
    pageUrl: (kind) => `data:${kind}`,
    readClipboardImage: () =>
      Promise.resolve({ png: Buffer.from('png'), thumb: 'data:image/png;base64,AA==' }),
    cursorWorkArea: () => AREA,
    workAreaAt: () => AREA,
    pluginDataDir: dataDir,
    fs: {
      mkdir: async (path) => {
        await caps.fs().mkdir(path, { recursive: true });
      },
      writeFile: async (path, bytes) => {
        await caps.fs().writeBytes(path, bytes);
      },
      remove: async (path) => {
        await caps.fs().remove(path, { force: true });
      },
    },
    sendCommand: (payload) => {
      listeners.get('quick-memo/command')?.(payload);
      return Promise.resolve([]);
    },
    probe: () => Promise.resolve(null),
    handleOf: () => '1',
    now: () => new Date(2026, 11, 15, 9, 5, 7),
    randomId: () => 'abc123',
    replyTimeoutMs: 5_000,
    warn: () => undefined,
  });
  const entries = (): { text: string; attachments: string[] }[] => {
    const file = join(dataDir, '随手记', '条目.json');
    if (!existsSync(file)) return [];
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
      entries: { text: string; attachments: string[] }[];
    };
    return parsed.entries;
  };
  /** 速记小框那扇窗的编号：handleInvoke 只认它发来的。 */
  const captureId = (): number => created[0]?.webContents.id ?? -1;
  return { host, dataDir, entries, dispose, captureId };
}

describe('速记小框接真随手记插件', () => {
  it('只贴图不写字按 Enter：插件真收下，条目只带图，刚写的图留着', async () => {
    const t = setup();
    try {
      await t.host.open();
      const pasted = await t.host.handleInvoke(t.captureId(), { action: 'pasteImage' });
      expect(pasted.ok).toBe(true);
      const saved = await t.host.handleInvoke(t.captureId(), {
        action: 'save',
        text: '',
        keepSource: false,
      });
      expect(saved).toEqual({ ok: true });
      const [entry] = t.entries();
      expect(entry?.text).toBe('');
      expect(entry?.attachments).toHaveLength(1);
      const image = join(t.dataDir, '随手记', ...String(entry?.attachments[0]).split('/'));
      expect(existsSync(image)).toBe(true);
    } finally {
      t.dispose();
    }
  });

  it('没字也没图：外壳先拦下，和插件说的同一句', async () => {
    const t = setup();
    try {
      await t.host.open();
      const saved = await t.host.handleInvoke(t.captureId(), {
        action: 'save',
        text: '  ',
        keepSource: false,
      });
      expect(saved).toEqual({ ok: false, error: EMPTY_TEXT });
      expect(t.entries()).toEqual([]);
    } finally {
      t.dispose();
    }
  });

  it('写了字照常存', async () => {
    const t = setup();
    try {
      await t.host.open();
      const saved = await t.host.handleInvoke(t.captureId(), {
        action: 'save',
        text: '买牛奶',
        keepSource: false,
      });
      expect(saved).toEqual({ ok: true });
      await vi.waitFor(() => expect(t.entries().map((item) => item.text)).toEqual(['买牛奶']));
    } finally {
      t.dispose();
    }
  });
});

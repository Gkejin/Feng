// 覆盖：随手记外壳底座（呼出、来源、截图落盘、交给插件、悬浮按钮拖动和贴边）
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  attachmentName,
  capturePosition,
  createQuickMemoHost,
  EMPTY_TEXT,
  FLOAT_SIZE,
  floatDefaultPosition,
  IMAGE_TOO_LARGE,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  NO_IMAGE,
  NOT_ENABLED,
  QUICK_MEMO_OPEN_CHANNEL,
  QUICK_MEMO_PINNED_CHANNEL,
  QUICK_MEMO_SOURCE_CHANNEL,
  snapToEdge,
  TEXT_TOO_LONG,
  thumbnailName,
  TIMED_OUT,
  TOO_MANY_IMAGES,
  type QuickMemoHostDeps,
  type QuickMemoWindow,
} from './quick-memo-window';

const AREA = { x: 0, y: 0, width: 1920, height: 1040 };

interface FakeWindow extends QuickMemoWindow {
  show: Mock<() => void>;
  showInactive: Mock<() => void>;
  focus: Mock<() => void>;
  destroy: Mock<() => void>;
  loadURL: Mock<(url: string) => Promise<void>>;
  setAlwaysOnTop: Mock<(flag: boolean) => void>;
  setSkipTaskbar: Mock<(skip: boolean) => void>;
  onTop: boolean | null;
  skipTaskbar: boolean | null;
  visible: boolean;
  destroyed: boolean;
  position: number[];
  sent: { channel: string; value: unknown }[];
  closed: () => void;
}

let nextId = 1;
function fakeWindow(): FakeWindow {
  const id = nextId++;
  const window: FakeWindow = {
    visible: false,
    destroyed: false,
    onTop: null,
    skipTaskbar: null,
    position: [0, 0],
    sent: [],
    closed: () => undefined,
    isDestroyed: () => window.destroyed,
    isVisible: () => window.visible,
    show: vi.fn(() => {
      window.visible = true;
    }),
    showInactive: vi.fn(() => {
      window.visible = true;
    }),
    hide: vi.fn(() => {
      window.visible = false;
    }),
    focus: vi.fn(),
    destroy: vi.fn(() => {
      window.destroyed = true;
      window.closed();
    }),
    setPosition: vi.fn((x: number, y: number) => {
      window.position = [x, y];
    }),
    getPosition: () => window.position,
    setAlwaysOnTop: vi.fn((flag: boolean) => {
      window.onTop = flag;
    }),
    setSkipTaskbar: vi.fn((skip: boolean) => {
      window.skipTaskbar = skip;
    }),
    getNativeWindowHandle: () => Buffer.alloc(8, id),
    loadURL: vi.fn(() => Promise.resolve()),
    on: (_event: 'closed', listener: () => void) => {
      window.closed = listener;
      return window;
    },
    webContents: {
      id,
      isDestroyed: () => false,
      send: (channel: string, value: unknown) => {
        window.sent.push({ channel, value });
      },
    },
  };
  return window;
}

function setup(overrides: Partial<QuickMemoHostDeps> = {}) {
  const windows: { capture: FakeWindow[]; float: FakeWindow[] } = { capture: [], float: [] };
  const written: string[] = [];
  const removed: string[] = [];
  const commands: Record<string, unknown>[] = [];
  let clipboard: { png: Buffer; thumb: string } | null = {
    png: Buffer.from('png'),
    thumb: 'data:image/png;base64,AA==',
  };
  let probeResult: { title: string; app: string } | null = { title: '周报', app: '某编辑器' };
  let autoReply: Record<string, unknown> | null = { ok: true };
  const deps: QuickMemoHostDeps = {
    createWindow: (kind) => {
      const window = fakeWindow();
      windows[kind].push(window);
      return window;
    },
    pageUrl: (kind) => `data:${kind}`,
    readClipboardImage: () => Promise.resolve(clipboard),
    cursorWorkArea: () => AREA,
    workAreaAt: () => AREA,
    pluginDataDir: join('数据', '插件数据', 'quick-memo'),
    fs: {
      mkdir: () => Promise.resolve(),
      writeFile: (path) => {
        written.push(path);
        return Promise.resolve();
      },
      remove: (path) => {
        removed.push(path);
        return Promise.resolve();
      },
    },
    sendCommand: (payload) => {
      commands.push(payload);
      if (autoReply !== null) {
        const reply = autoReply;
        queueMicrotask(() =>
          host.acceptEvent({
            type: 'quick-memo/state',
            pluginId: 'quick-memo',
            state: { requestId: payload['requestId'], op: payload['op'], ...reply },
          }),
        );
      }
      return Promise.resolve([]);
    },
    probe: () => Promise.resolve(probeResult),
    handleOf: (window) => String(window.webContents.id),
    now: () => new Date(2026, 11, 13, 9, 5, 7),
    randomId: () => 'abc123',
    replyTimeoutMs: 50,
    warn: () => undefined,
    ...overrides,
  };
  const host = createQuickMemoHost(deps);
  return {
    host,
    windows,
    written,
    removed,
    commands,
    setClipboard: (value: typeof clipboard) => {
      clipboard = value;
    },
    setProbe: (value: typeof probeResult) => {
      probeResult = value;
    },
    setReply: (value: Record<string, unknown> | null) => {
      autoReply = value;
    },
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

beforeEach(() => {
  nextId = 1;
});
afterEach(() => {
  vi.useRealTimers();
});

describe('随手记速记小窗', () => {
  it('第一次呼出现建窗口、摆到屏幕上方偏中、显示并聚焦，再补上来源', async () => {
    const t = setup();
    await t.host.open();
    const capture = t.windows.capture[0]!;
    expect(capture.loadURL).toHaveBeenCalledWith('data:capture');
    expect(capture.position).toEqual([capturePosition(AREA).x, capturePosition(AREA).y]);
    expect(capture.show).toHaveBeenCalled();
    expect(capture.focus).toHaveBeenCalled();
    expect(capture.sent[0]).toEqual({
      channel: QUICK_MEMO_OPEN_CHANNEL,
      value: { seq: 1, fresh: true, pinned: true },
    });
    await flush();
    expect(capture.sent[1]).toEqual({
      channel: QUICK_MEMO_SOURCE_CHANNEL,
      value: { seq: 1, source: { title: '周报', app: '某编辑器' } },
    });
  });

  it('已经开着再按一次：不重建、不清草稿，只聚焦', async () => {
    const t = setup();
    await t.host.open();
    await t.host.open();
    expect(t.windows.capture).toHaveLength(1);
    expect(t.windows.capture[0]!.sent.at(-1)).toEqual({
      channel: QUICK_MEMO_OPEN_CHANNEL,
      value: { seq: 1, fresh: false, pinned: true },
    });
  });

  it('窗口置顶：默认压在别的窗口上面、不占任务栏；关掉后改回普通窗口、任务栏能找到，开窗消息带上当前状态', async () => {
    const t = setup();
    await t.host.open();
    const capture = t.windows.capture[0]!;
    expect(capture.onTop).toBe(true);
    expect(capture.skipTaskbar).toBe(true);
    t.host.setPinned(false);
    expect(capture.onTop).toBe(false);
    expect(capture.skipTaskbar).toBe(false);
    expect(capture.sent.at(-1)).toEqual({
      channel: QUICK_MEMO_PINNED_CHANNEL,
      value: { pinned: false },
    });
    await t.host.open();
    expect(capture.sent.at(-1)).toEqual({
      channel: QUICK_MEMO_OPEN_CHANNEL,
      value: { seq: 1, fresh: false, pinned: false },
    });
  });

  it('窗口置顶：设置里先关掉再第一次呼出，新窗口一建出来就不置顶', async () => {
    const t = setup();
    t.host.setPinned(false);
    await t.host.open();
    const capture = t.windows.capture[0]!;
    expect(capture.onTop).toBe(false);
    expect(capture.skipTaskbar).toBe(false);
    expect(capture.sent[0]).toEqual({
      channel: QUICK_MEMO_OPEN_CHANNEL,
      value: { seq: 1, fresh: true, pinned: false },
    });
  });

  it('窗口置顶：小窗里按图钉，窗口马上换、记进设置；设置回推同样的值不重复动窗口', async () => {
    const savePinned = vi.fn();
    const t = setup({ savePinned });
    await t.host.open();
    const capture = t.windows.capture[0]!;
    const calls = capture.setAlwaysOnTop.mock.calls.length;
    await expect(
      t.host.handleInvoke(capture.webContents.id, { action: 'setPinned', pinned: false }),
    ).resolves.toEqual({ ok: true });
    expect(capture.onTop).toBe(false);
    expect(savePinned).toHaveBeenCalledWith(false);
    t.host.setPinned(false);
    expect(capture.setAlwaysOnTop.mock.calls.length).toBe(calls + 1);
  });

  it('窗口置顶：记设置失败不影响窗口，只记一句', async () => {
    const warn = vi.fn();
    const t = setup({
      warn,
      savePinned: () => {
        throw new Error('后台没连上');
      },
    });
    await t.host.open();
    const capture = t.windows.capture[0]!;
    await expect(
      t.host.handleInvoke(capture.webContents.id, { action: 'setPinned', pinned: false }),
    ).resolves.toEqual({ ok: true });
    expect(capture.onTop).toBe(false);
    expect(warn).toHaveBeenCalled();
  });

  it('来源读不到就不补', async () => {
    const t = setup();
    t.setProbe(null);
    await t.host.open();
    await flush();
    expect(t.windows.capture[0]!.sent.map((item) => item.channel)).toEqual([
      QUICK_MEMO_OPEN_CHANNEL,
    ]);
  });

  it('读来源时跳过风自己的窗口句柄', async () => {
    const probe = vi.fn(() => Promise.resolve(null));
    const t = setup({ probe });
    await t.host.open();
    expect(probe).toHaveBeenCalledWith(['1']);
  });

  it('不是速记窗发来的命令一律拒', async () => {
    const t = setup();
    await t.host.open();
    await expect(t.host.handleInvoke(999, { action: 'cancel' })).resolves.toEqual({
      ok: false,
      error: '页面来源不被允许',
    });
    const id = t.windows.capture[0]!.webContents.id;
    await expect(t.host.handleInvoke(id, 'bad')).resolves.toMatchObject({ ok: false });
    await expect(t.host.handleInvoke(id, { action: 'rm' })).resolves.toMatchObject({ ok: false });
    await expect(t.host.handleInvoke(id, { action: 'ready' })).resolves.toEqual({ ok: true });
  });

  it('只有文字：发给插件，带上来源，回执成功就藏起', async () => {
    const t = setup();
    await t.host.open();
    await flush();
    const capture = t.windows.capture[0]!;
    const result = await t.host.handleInvoke(capture.webContents.id, {
      action: 'save',
      text: '  明早跟某人对一下方案  ',
      keepSource: true,
    });
    expect(result).toEqual({ ok: true });
    expect(t.commands[0]).toMatchObject({
      op: 'memo.add',
      text: '明早跟某人对一下方案',
      source: { title: '周报', app: '某编辑器' },
      attachments: [],
      via: 'capture',
    });
    expect(capture.visible).toBe(false);
    expect(t.written).toEqual([]);
  });

  it('点掉来源就不记来源', async () => {
    const t = setup();
    await t.host.open();
    await flush();
    const id = t.windows.capture[0]!.webContents.id;
    await t.host.handleInvoke(id, { action: 'save', text: '记一笔', keepSource: false });
    expect(t.commands[0]).toMatchObject({ source: null });
  });

  it('空的不存、太长的不存', async () => {
    const t = setup();
    await t.host.open();
    const id = t.windows.capture[0]!.webContents.id;
    await expect(t.host.handleInvoke(id, { action: 'save', text: '   ' })).resolves.toEqual({
      ok: false,
      error: EMPTY_TEXT,
    });
    await expect(
      t.host.handleInvoke(id, { action: 'save', text: 'a'.repeat(20_001) }),
    ).resolves.toEqual({ ok: false, error: TEXT_TOO_LONG });
    expect(t.commands).toEqual([]);
  });

  it('长度按字数算，和插件一样：两万个表情（四万个 UTF-16 码元）照存，多一个才拦', async () => {
    const t = setup();
    await t.host.open();
    const id = t.windows.capture[0]!.webContents.id;
    await expect(
      t.host.handleInvoke(id, { action: 'save', text: '😀'.repeat(20_001) }),
    ).resolves.toEqual({ ok: false, error: TEXT_TOO_LONG });
    await expect(
      t.host.handleInvoke(id, { action: 'save', text: '😀'.repeat(20_000) }),
    ).resolves.toEqual({ ok: true });
    expect(t.commands).toHaveLength(1);
  });

  it('粘图先留在内存，保存时才写进随手记/附件/，条目里记相对路径', async () => {
    const t = setup();
    await t.host.open();
    const id = t.windows.capture[0]!.webContents.id;
    const pasted = await t.host.handleInvoke(id, { action: 'pasteImage' });
    expect(pasted).toEqual({ ok: true, id: 'img-abc123', thumb: 'data:image/png;base64,AA==' });
    expect(t.written).toEqual([]);
    await t.host.handleInvoke(id, { action: 'save', text: '', keepSource: true });
    const name = attachmentName(new Date(2026, 11, 13, 9, 5, 7), 'abc123');
    const dir = join('数据', '插件数据', 'quick-memo', '随手记', '附件');
    // 原图和小框那张缩略图各一份：整页只读缩略图。
    expect(t.written).toEqual([join(dir, name), join(dir, thumbnailName(name))]);
    expect(t.commands[0]).toMatchObject({ attachments: [`附件/${name}`] });
  });

  it('去掉的图不写；取消就整份丢掉', async () => {
    const t = setup();
    await t.host.open();
    const id = t.windows.capture[0]!.webContents.id;
    await t.host.handleInvoke(id, { action: 'pasteImage' });
    await t.host.handleInvoke(id, { action: 'removeImage', id: 'img-abc123' });
    await t.host.handleInvoke(id, { action: 'save', text: '只留文字', keepSource: true });
    expect(t.written).toEqual([]);
    await t.host.open();
    await t.host.handleInvoke(id, { action: 'pasteImage' });
    await t.host.handleInvoke(id, { action: 'cancel' });
    expect(t.windows.capture[0]!.visible).toBe(false);
    await t.host.open();
    await t.host.handleInvoke(id, { action: 'save', text: '新的一条', keepSource: true });
    expect(t.written).toEqual([]);
  });

  it('剪贴板没图、读图出错、图太大、张数超了都给中文原因', async () => {
    const t = setup();
    await t.host.open();
    const id = t.windows.capture[0]!.webContents.id;
    t.setClipboard(null);
    await expect(t.host.handleInvoke(id, { action: 'pasteImage' })).resolves.toEqual({
      ok: false,
      error: NO_IMAGE,
    });
    t.setClipboard({ png: Buffer.alloc(MAX_IMAGE_BYTES + 1), thumb: '' });
    await expect(t.host.handleInvoke(id, { action: 'pasteImage' })).resolves.toEqual({
      ok: false,
      error: IMAGE_TOO_LARGE,
    });
    t.setClipboard({ png: Buffer.from('x'), thumb: '' });
    for (let index = 0; index < MAX_IMAGES; index += 1) {
      await t.host.handleInvoke(id, { action: 'pasteImage' });
    }
    await expect(t.host.handleInvoke(id, { action: 'pasteImage' })).resolves.toEqual({
      ok: false,
      error: TOO_MANY_IMAGES,
    });
    const broken = setup({ readClipboardImage: () => Promise.reject(new Error('坏了')) });
    await broken.host.open();
    await expect(
      broken.host.handleInvoke(broken.windows.capture[0]!.webContents.id, { action: 'pasteImage' }),
    ).resolves.toEqual({ ok: false, error: NO_IMAGE });
  });

  it('插件没开：发不出去，刚写的图删掉，框留着', async () => {
    const t = setup({ sendCommand: () => Promise.reject(new Error('插件没装')) });
    await t.host.open();
    const capture = t.windows.capture[0]!;
    await t.host.handleInvoke(capture.webContents.id, { action: 'pasteImage' });
    const result = await t.host.handleInvoke(capture.webContents.id, {
      action: 'save',
      text: '记一笔',
      keepSource: true,
    });
    expect(result).toEqual({ ok: false, error: NOT_ENABLED });
    expect(t.removed).toEqual(t.written);
    expect(capture.visible).toBe(true);
  });

  it('插件回了失败：带回它的原因，图删掉', async () => {
    const t = setup();
    t.setReply({ ok: false, error: '磁盘满了，没存上' });
    await t.host.open();
    const id = t.windows.capture[0]!.webContents.id;
    await t.host.handleInvoke(id, { action: 'pasteImage' });
    await expect(
      t.host.handleInvoke(id, { action: 'save', text: '记一笔', keepSource: true }),
    ).resolves.toEqual({ ok: false, error: '磁盘满了，没存上' });
    expect(t.removed).toHaveLength(2);
  });

  it('插件一直不回：到点报太慢', async () => {
    const t = setup();
    t.setReply(null);
    await t.host.open();
    const id = t.windows.capture[0]!.webContents.id;
    await expect(
      t.host.handleInvoke(id, { action: 'save', text: '记一笔', keepSource: true }),
    ).resolves.toEqual({ ok: false, error: TIMED_OUT });
  });

  it('超时不删图；同一份草稿再按 Enter 沿用同一个请求号和图，不重写', async () => {
    const t = setup();
    t.setReply(null);
    await t.host.open();
    const id = t.windows.capture[0]!.webContents.id;
    await t.host.handleInvoke(id, { action: 'pasteImage' });
    await expect(
      t.host.handleInvoke(id, { action: 'save', text: '记一笔', keepSource: true }),
    ).resolves.toEqual({ ok: false, error: TIMED_OUT });
    expect(t.written).toHaveLength(2);
    expect(t.removed).toEqual([]);
    t.setReply({ ok: true });
    await expect(
      t.host.handleInvoke(id, { action: 'save', text: '记一笔', keepSource: true }),
    ).resolves.toEqual({ ok: true });
    expect(t.written).toHaveLength(2);
    expect(t.commands).toHaveLength(2);
    expect(t.commands[1]!['requestId']).toBe(t.commands[0]!['requestId']);
    expect(t.commands[1]!['attachments']).toEqual(t.commands[0]!['attachments']);
    expect(t.removed).toEqual([]);
  });

  it('超时后改了草稿就当新的一条；迟到的回话说没存成才删那次的图，存成了留着', async () => {
    let counter = 0;
    const t = setup({ randomId: () => `r${String((counter += 1))}` });
    t.setReply(null);
    await t.host.open();
    const id = t.windows.capture[0]!.webContents.id;
    await t.host.handleInvoke(id, { action: 'pasteImage' });
    await t.host.handleInvoke(id, { action: 'save', text: '甲', keepSource: true });
    const firstId = t.commands[0]!['requestId'];
    // 迟到的回话说存成了：图被条目用着，不删。
    expect(
      t.host.acceptEvent({
        type: 'quick-memo/state',
        state: { requestId: firstId, op: 'memo.add', ok: true },
      }),
    ).toBe(true);
    expect(t.removed).toEqual([]);
    // 再超时一次，这回改了正文：用新请求号。迟到的回话说没存成：删那次写的图。
    await t.host.handleInvoke(id, { action: 'save', text: '乙', keepSource: true });
    const secondId = t.commands[1]!['requestId'];
    await t.host.handleInvoke(id, { action: 'save', text: '乙改', keepSource: true });
    expect(t.commands[2]!['requestId']).not.toBe(secondId);
    expect(
      t.host.acceptEvent({
        type: 'quick-memo/state',
        state: { requestId: secondId, op: 'memo.add', ok: false, error: '磁盘满了' },
      }),
    ).toBe(true);
    await vi.waitFor(() => expect(t.removed).toHaveLength(2));
  });

  it('不认领别人的回执', () => {
    const t = setup();
    expect(t.host.acceptEvent({ type: 'canvas/state', state: { requestId: 'x' } })).toBe(false);
    expect(t.host.acceptEvent({ type: 'quick-memo/state', state: { requestId: 'x' } })).toBe(false);
    expect(t.host.acceptEvent({ type: 'quick-memo/state', state: 'x' })).toBe(false);
    expect(t.host.acceptEvent(null)).toBe(false);
  });

  it('退出时收掉窗口', async () => {
    const t = setup();
    await t.host.open();
    t.host.dispose();
    expect(t.windows.capture[0]!.destroy).toHaveBeenCalled();
    await t.host.open();
    expect(t.windows.capture).toHaveLength(1);
  });
});

describe('随手记悬浮按钮', () => {
  it('打开就摆在主屏右边缘，不抢焦点；关掉只藏起来', async () => {
    const t = setup();
    await t.host.setFloatingButton(true);
    const float = t.windows.float[0]!;
    expect(float.loadURL).toHaveBeenCalledWith('data:float');
    expect(float.position).toEqual([floatDefaultPosition(AREA).x, floatDefaultPosition(AREA).y]);
    expect(float.showInactive).toHaveBeenCalled();
    expect(float.show).not.toHaveBeenCalled();
    await t.host.setFloatingButton(false);
    expect(float.visible).toBe(false);
    expect(float.destroy).not.toHaveBeenCalled();
    await t.host.setFloatingButton(true);
    expect(t.windows.float).toHaveLength(1);
    expect(float.visible).toBe(true);
  });

  it('随手记插件关掉：悬浮按钮藏起、小框收起、呼出不再弹；装回来按设置摆回', async () => {
    const t = setup();
    await t.host.setFloatingButton(true);
    const float = t.windows.float[0]!;
    await t.host.open();
    const capture = t.windows.capture[0]!;
    expect(capture.visible).toBe(true);
    await t.host.setPluginLoaded(false);
    expect(float.visible).toBe(false);
    expect(capture.visible).toBe(false);
    await t.host.open();
    expect(capture.visible).toBe(false);
    // 插件关着时设置里再开悬浮按钮：只记下，不摆出来。
    await t.host.setFloatingButton(true);
    expect(float.visible).toBe(false);
    await t.host.setPluginLoaded(true);
    expect(float.visible).toBe(true);
    await t.host.open();
    expect(capture.visible).toBe(true);
  });

  it('插件关着时悬浮按钮设置是关的：装回来也不摆', async () => {
    const t = setup();
    await t.host.setPluginLoaded(false);
    await t.host.setPluginLoaded(true);
    expect(t.windows.float).toHaveLength(0);
  });

  it('点一下呼出速记框', async () => {
    const t = setup();
    await t.host.setFloatingButton(true);
    const float = t.windows.float[0]!;
    t.host.handleFloat(float.webContents.id, { action: 'open' });
    await flush();
    expect(t.windows.capture).toHaveLength(1);
  });

  it('拖动跟着走，松手贴回最近的边；别的窗口发来的不理', async () => {
    const t = setup();
    await t.host.setFloatingButton(true);
    const float = t.windows.float[0]!;
    t.host.handleFloat(999, { action: 'open' });
    t.host.handleFloat(float.webContents.id, { action: 'dragStart' });
    t.host.handleFloat(float.webContents.id, { action: 'drag', dx: -1500, dy: -300 });
    const [x, y] = float.position;
    expect(x).toBe(floatDefaultPosition(AREA).x - 1500);
    t.host.handleFloat(float.webContents.id, { action: 'drag', dx: Number.NaN, dy: 0 });
    t.host.handleFloat(float.webContents.id, { action: 'dragEnd' });
    expect(float.position).toEqual([2, y]);
    expect(t.windows.capture).toHaveLength(0);
  });
});

describe('随手记小工具', () => {
  it('附件名只有时间戳和随机段', () => {
    expect(attachmentName(new Date(2026, 0, 2, 3, 4, 5), 'a/b\\c..d')).toBe(
      '20260102-030405-abcd.png',
    );
    expect(attachmentName(new Date(2026, 0, 2, 3, 4, 5), '///')).toBe('20260102-030405-0.png');
  });

  it('贴边：靠左贴左、靠右贴右，上下夹在工作区里', () => {
    expect(snapToEdge({ x: 100, y: -50 }, AREA)).toEqual({ x: 2, y: 2 });
    expect(snapToEdge({ x: 1500, y: 5000 }, AREA)).toEqual({
      x: AREA.width - FLOAT_SIZE.width - 2,
      y: AREA.height - FLOAT_SIZE.height - 2,
    });
  });
});

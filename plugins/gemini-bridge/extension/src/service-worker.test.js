/*
 * 风 · Gemini 助手 service-worker.js 单测：代码版本握手、重载换新代码、关浏览器（只关本扩展自己开的页）、
 * 自己开的页记进 storage.session（后台被回收重启后还认得）、换新代码垫的页算自己开的、
 * 用完删会话的收尾（每种结局都报 cleanup-done）、题目页带一次性串、断线丢题。
 * chrome 接口和 WebSocket 都是假的，不起浏览器、不连连接器。
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CODE = readFileSync(new URL('./service-worker.js', import.meta.url), 'utf8');
const EXT_ID = 'dkfjckffdmlmjhciddfibbopjpnllnmd';

function loadWorker(opts = {}) {
  const listeners = {};
  const on = (name) => (fn) => {
    (listeners[name] ||= []).push(fn);
  };
  const imported = [];
  const created = [];
  const delivered = [];
  const removedTabs = [];
  const removedWindows = [];
  let reloads = 0;
  let windows = opts.windows ?? [{ id: 1, tabs: [{ id: 5, url: 'chrome://newtab/' }] }];
  const sockets = [];
  // chrome.storage.session 的假实现：后台被回收重启后这份还在，浏览器会话结束才清。
  const sessionStore = opts.ownTabs ? { ownTabIds: [...opts.ownTabs] } : {};

  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      sockets.push(this);
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.readyState = 3;
    }
  }
  FakeWebSocket.OPEN = 1;
  FakeWebSocket.CONNECTING = 0;

  const self = {};
  const bootstrapText =
    "self.FENG_BRIDGE = { url: 'ws://127.0.0.1:32275/gemini-bridge', token: 'T' };";
  let nextTabId = 42;
  const context = {
    self,
    Date,
    Promise,
    JSON,
    Math,
    Error,
    encodeURIComponent,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id),
    setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
    clearInterval: (id) => globalThis.clearInterval(id),
    importScripts: (path) => {
      imported.push(path);
      if (String(path).includes('bootstrap')) {
        self.FENG_BRIDGE = { url: 'ws://127.0.0.1:32275/gemini-bridge', token: 'T' };
      }
      if (String(path).includes('build') && opts.build !== undefined) self.FENG_BUILD = opts.build;
    },
    fetch: () => Promise.resolve({ ok: true, text: () => Promise.resolve(bootstrapText) }),
    WebSocket: FakeWebSocket,
    chrome: {
      runtime: {
        id: EXT_ID,
        lastError: undefined,
        getURL: (p) => 'chrome-extension://' + EXT_ID + '/' + p,
        getManifest: () => ({ version: '1.0.0.9' }),
        onMessage: { addListener: on('message') },
        onInstalled: { addListener: on('installed') },
        onStartup: { addListener: on('startup') },
        sendMessage: () => undefined,
        reload: () => {
          reloads += 1;
        },
      },
      storage: {
        local: { set: () => undefined, get: (keys, cb) => cb && cb({}) },
        session: {
          set: (obj) => {
            Object.assign(sessionStore, obj);
          },
          get: (key, cb) => cb && cb({ [key]: sessionStore[key] }),
        },
      },
      alarms: { create: () => undefined, onAlarm: { addListener: on('alarm') } },
      windows: {
        getAll: (info, cb) => cb(windows),
        remove: (id) => {
          removedWindows.push(id);
        },
      },
      tabs: {
        create: (info, cb) => {
          created.push(info);
          cb({ id: nextTabId++ });
        },
        get: (id, cb) => cb({ id, status: opts.tabStatus ?? 'complete' }),
        sendMessage: (id, msg, cb) => {
          delivered.push({ tabId: id, msg });
          if (cb) cb({ ok: true });
        },
        remove: (id) => {
          removedTabs.push(id);
        },
        onRemoved: { addListener: on('removed') },
        onUpdated: { addListener: on('updated') },
      },
    },
  };
  runInNewContext(CODE, context);

  const socket = () => sockets[sockets.length - 1];
  return {
    imported,
    created,
    delivered,
    removedTabs,
    removedWindows,
    reloads: () => reloads,
    /** storage.session 里记下的自己开的页：后台重启后靠它认回。 */
    ownTabsInStorage: () =>
      Array.isArray(sessionStore.ownTabIds) ? [...sessionStore.ownTabIds] : [],
    /** storage.session 里记下的题目页一次性串：关页时作废。 */
    jobTokensInStorage: () =>
      Array.isArray(sessionStore.jobTokens) ? [...sessionStore.jobTokens] : [],
    setWindows(next) {
      windows = next;
    },
    /** 连接打开：后台脚本发握手。 */
    open() {
      const ws = socket();
      ws.readyState = 1;
      ws.onopen?.();
    },
    toBridge: () => socket().sent,
    fromBridge(msg) {
      socket().onmessage?.({ data: JSON.stringify(msg) });
    },
    fromPage(msg, tabId = 42) {
      for (const fn of listeners.message ?? []) fn(msg, { tab: { id: tabId } }, () => undefined);
    },
    /** 页被关掉（用户点的、或浏览器自己关的）：走 chrome.tabs.onRemoved。 */
    tabClosed(tabId) {
      for (const fn of listeners.removed ?? []) fn(tabId, { isWindowClosing: false });
    },
    dropConnection() {
      const ws = socket();
      ws.readyState = 3;
      ws.onclose?.();
    },
  };
}

async function settle(ms = 50) {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await vi.advanceTimersByTimeAsync(ms);
}

async function ready(opts) {
  const h = loadWorker(opts);
  await settle();
  h.open();
  await settle();
  return h;
}

describe('Gemini service worker：代码版本和换新代码', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('从扩展根目录载入代码版本文件，握手时报出来', async () => {
    const h = await ready({ build: '1.0.0.9' });
    expect(h.imported).toContain('/src/build.js');
    expect(h.toBridge().find((m) => m.type === 'hello')).toMatchObject({
      type: 'hello',
      extensionId: EXT_ID,
      version: '1.0.0.9',
      build: '1.0.0.9',
    });
  });

  it('连接器说有新代码：手上没题就重载；有题在跑不打断', async () => {
    const idle = await ready({ build: '1.0.0.8' });
    idle.fromBridge({ type: 'reload', version: '1.0.0.9' });
    expect(idle.reloads()).toBe(1);

    const busy = await ready({ build: '1.0.0.8' });
    busy.fromBridge({ type: 'ask', id: 'a-1', prompt: '问一句' });
    await settle();
    busy.fromBridge({ type: 'reload', version: '1.0.0.9' });
    expect(busy.reloads()).toBe(0);
  });
});

describe('Gemini service worker：题目页和用完删会话', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('题目页地址带一次性串（页面脚本只认这个格式），每件题一个新串、带开页时间', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromBridge({ type: 'ask', id: 'g-1', prompt: '问一句' });
    h.fromBridge({ type: 'ask', id: 's-1', prompt: '搜一句', site: 'search' });
    await settle();
    const urls = h.created.map((c) => c.url);
    expect(urls).toHaveLength(2);
    expect(urls[0].startsWith('https://gemini.google.com/app#feng-job=')).toBe(true);
    expect(urls[1].startsWith('https://www.google.com/search?udm=50#feng-job=')).toBe(true);
    const tokenOf = (url) => {
      const matched = /#feng-job=([0-9a-z]+-[0-9a-f]{32})$/.exec(url);
      expect(matched).not.toBeNull();
      return matched[1];
    };
    const tokens = urls.map(tokenOf);
    // 一次性：两件题不是同一个串。
    expect(tokens[0]).not.toBe(tokens[1]);
    for (const token of tokens) {
      // 串头是开页时间，页面脚本按它判时效（十分钟内才认）。
      const issuedAt = parseInt(token.split('-')[0], 36);
      expect(Math.abs(Date.now() - issuedAt)).toBeLessThan(60 * 1000);
    }
    expect(h.created.every((c) => c.active === false)).toBe(true);
    // 发出去的串记在后台（storage.session）：页面脚本认的是后台现发的串。
    expect(h.jobTokensInStorage().slice().sort()).toEqual(tokens.slice().sort());
  });

  it('题目页关了：那个一次性串作废，不留在后台', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromBridge({ type: 'ask', id: 'g-1', prompt: '问一句' });
    await settle();
    expect(h.jobTokensInStorage()).toHaveLength(1);
    h.tabClosed(42);
    expect(h.jobTokensInStorage()).toEqual([]);
  });

  it('要删会话：回答先交回，标签页留着等页面删完；页面报删完再关页，结果转给连接器', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromBridge({ type: 'ask', id: 'd-1', prompt: '问一句', deleteChat: true });
    await settle();
    expect(h.delivered.find((d) => d.msg.type === 'ask').msg).toMatchObject({
      id: 'd-1',
      deleteChat: true,
    });

    h.fromPage({ type: 'answer', id: 'd-1', text: '答', links: [] });
    expect(h.toBridge().some((m) => m.type === 'answer' && m.id === 'd-1')).toBe(true);
    expect(h.removedTabs).toEqual([]);

    h.fromPage({ type: 'cleanup-done', id: 'd-1', ok: true, step: 'done' });
    expect(h.toBridge().find((m) => m.type === 'cleanup-done')).toEqual({
      type: 'cleanup-done',
      id: 'd-1',
      ok: true,
      step: 'done',
    });
    expect(h.removedTabs).toEqual([42]);
  });

  it('页面一直不报删完：最多等 45 秒，到点补一条 cleanup-done（ok:false、step:timeout）再关页', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromBridge({ type: 'ask', id: 'd-2', prompt: '问一句', deleteChat: true });
    await settle();
    h.fromPage({ type: 'answer', id: 'd-2', text: '答', links: [] });
    // 页面最坏要连着发两条请求、各 15 秒，等到 30 秒不能抢在它前面收尾。
    await settle(44_000);
    expect(h.removedTabs).toEqual([]);
    expect(h.toBridge().some((m) => m.type === 'cleanup-done')).toBe(false);
    await settle(1_500);
    expect(h.toBridge().find((m) => m.type === 'cleanup-done')).toEqual({
      type: 'cleanup-done',
      id: 'd-2',
      ok: false,
      step: 'timeout',
    });
    expect(h.removedTabs).toEqual([42]);
  });

  it('删会话时页被关了：补一条 cleanup-done（ok:false、step:tab-closed）再收，不报错也不重复报', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromBridge({ type: 'ask', id: 'd-3', prompt: '问一句', deleteChat: true });
    await settle();
    h.fromPage({ type: 'answer', id: 'd-3', text: '答', links: [] });
    h.tabClosed(42);
    expect(h.toBridge().find((m) => m.type === 'cleanup-done')).toEqual({
      type: 'cleanup-done',
      id: 'd-3',
      ok: false,
      step: 'tab-closed',
    });
    expect(h.toBridge().some((m) => m.type === 'error')).toBe(false);
    // 这题已经收掉了：到点不再补一条，也不再去找那个页关。
    await settle(50_000);
    expect(h.toBridge().filter((m) => m.type === 'cleanup-done')).toHaveLength(1);
    expect(h.removedTabs).toEqual([]);
  });

  it('不删会话的（设置成留着、或谷歌搜索）：回答交回当场关页', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromBridge({ type: 'ask', id: 'k-1', prompt: '问一句', deleteChat: false });
    await settle();
    h.fromPage({ type: 'answer', id: 'k-1', text: '答', links: [] });
    expect(h.removedTabs).toEqual([42]);

    h.fromBridge({ type: 'ask', id: 's-2', prompt: '搜一句', site: 'search', deleteChat: true });
    await settle();
    expect(h.delivered.find((d) => d.msg.id === 's-2').msg.deleteChat).toBe(false);
  });

  it('连接断了：手上的题全部丢掉、关掉它们的标签页，不留孤儿页', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromBridge({ type: 'ask', id: 'o-1', prompt: '问一句' });
    await settle();
    h.dropConnection();
    expect(h.removedTabs).toEqual([42]);
  });
});

describe('Gemini service worker：用完关浏览器', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('有题在跑：回 busy，不关', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromBridge({ type: 'ask', id: 'b-1', prompt: '问一句' });
    await settle();
    h.fromBridge({ type: 'close-browser', id: 'close-1' });
    expect(h.toBridge().find((m) => m.type === 'close-browser-result')).toMatchObject({
      id: 'close-1',
      closed: false,
      reason: 'busy',
    });
    expect(h.removedWindows).toEqual([]);
  });

  it('浏览器里有用户自己的页（空白页也算）：回 user-tabs，一个窗口都不关', async () => {
    const h = await ready({
      build: '1.0.0.9',
      windows: [
        {
          id: 1,
          tabs: [
            { id: 5, url: 'chrome://newtab/' },
            { id: 6, url: 'https://example.com/' },
          ],
        },
      ],
    });
    h.fromBridge({ type: 'close-browser', id: 'close-2' });
    expect(h.toBridge().find((m) => m.type === 'close-browser-result')).toMatchObject({
      closed: false,
      reason: 'user-tabs',
      userTabs: 2,
    });
    expect(h.removedWindows).toEqual([]);
  });

  it('用户刚开的空白页、地址还没出来的页：都算用户的页，回 user-tabs，一个窗口都不关', async () => {
    const h = await ready({
      build: '1.0.0.9',
      windows: [
        { id: 1, tabs: [{ id: 5, url: 'chrome://newtab/' }] },
        { id: 2, tabs: [{ id: 9, url: '' }] },
        { id: 3, tabs: [{ id: 7, url: 'chrome-extension://' + EXT_ID + '/src/reload.html' }] },
      ],
    });
    h.fromBridge({ type: 'close-browser', id: 'close-4' });
    expect(h.toBridge().find((m) => m.type === 'close-browser-result')).toMatchObject({
      id: 'close-4',
      closed: false,
      reason: 'user-tabs',
      userTabs: 2,
    });
    expect(h.removedWindows).toEqual([]);
  });

  it('只剩本扩展自己开的题页和扩展页：先回已关，再关掉那些窗口', async () => {
    // 页面一直不就绪：这题按报错收掉，扩展开的那页（编号 42）还留着，只有本扩展知道它是自己开的。
    const h = await ready({ build: '1.0.0.9', tabStatus: 'loading' });
    h.fromBridge({ type: 'ask', id: 'm-1', prompt: '问一句' });
    await settle();
    await settle(61_000);
    expect(h.toBridge().some((m) => m.type === 'error' && m.id === 'm-1')).toBe(true);
    h.setWindows([
      { id: 1, tabs: [{ id: 42, url: 'https://gemini.google.com/app#feng-job' }] },
      { id: 2, tabs: [{ id: 7, url: 'chrome-extension://' + EXT_ID + '/src/reload.html' }] },
    ]);
    h.fromBridge({ type: 'close-browser', id: 'close-5' });
    expect(h.toBridge().find((m) => m.type === 'close-browser-result')).toMatchObject({
      id: 'close-5',
      closed: true,
      userTabs: 0,
    });
    expect(h.removedWindows).toEqual([1, 2]);
  });

  it('后台被回收重启：从 storage.session 读回自己开的题页，关浏览器时照样认得、把窗口关掉', async () => {
    // 上一轮后台开题页 42 时记下的；后台被回收后内存里的集合没了，只剩这份。
    const h = await ready({
      build: '1.0.0.9',
      ownTabs: [42],
      windows: [{ id: 1, tabs: [{ id: 42, url: 'https://gemini.google.com/app#feng-job' }] }],
    });
    expect(h.ownTabsInStorage()).toEqual([42]);
    h.fromBridge({ type: 'close-browser', id: 'close-6' });
    expect(h.toBridge().find((m) => m.type === 'close-browser-result')).toMatchObject({
      id: 'close-6',
      closed: true,
      userTabs: 0,
    });
    expect(h.removedWindows).toEqual([1]);
  });

  it('换新代码垫的空白页：reload.js 报上编号后算本扩展的页，关浏览器时一起关掉', async () => {
    const h = await ready({ build: '1.0.0.9' });
    // reload.js 垫完空白页（编号 99）再重载，重载前把编号报给后台。
    h.fromPage({ type: 'own-tab', tabId: 99 }, 99);
    expect(h.ownTabsInStorage()).toEqual([99]);
    h.setWindows([{ id: 1, tabs: [{ id: 99, url: 'chrome://newtab/' }] }]);
    h.fromBridge({ type: 'close-browser', id: 'close-7' });
    expect(h.toBridge().find((m) => m.type === 'close-browser-result')).toMatchObject({
      id: 'close-7',
      closed: true,
      userTabs: 0,
    });
    expect(h.removedWindows).toEqual([1]);
  });

  it('自己开的页记进 storage.session，关掉后删掉', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromBridge({ type: 'ask', id: 'p-1', prompt: '问一句', deleteChat: false });
    await settle();
    expect(h.ownTabsInStorage()).toEqual([42]);
    h.fromPage({ type: 'answer', id: 'p-1', text: '答', links: [] });
    expect(h.removedTabs).toEqual([42]);
    expect(h.ownTabsInStorage()).toEqual([]);
  });
});

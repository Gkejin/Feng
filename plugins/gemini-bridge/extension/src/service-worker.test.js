/*
 * 风 · Gemini 助手 service-worker.js 单测：代码版本握手、重载换新代码、关浏览器（只关本扩展自己开的页）、
 * 自己开的页记进 storage.session（后台被回收重启后还认得）、换新代码垫的页算自己开的
 * （记进 storage.local：扩展重载会清掉 storage.session，浏览器重启时才清）、
 * 用完删会话的收尾（每种结局都报 cleanup-done）、题目页带一次性串、断线丢题。
 * chrome 接口和 WebSocket 都是假的，不起浏览器、不连连接器。
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RELOAD_DEFERRED_TYPE } from '../../connector/config.mjs';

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
  // chrome.storage.session 的假实现：后台被回收重启后这份还在，浏览器会话结束才清；
  // 扩展重载（runtime.reload）也会清，模拟时新起后台不传 ownTabs 就是清空了的。
  const sessionStore = opts.ownTabs ? { ownTabIds: [...opts.ownTabs] } : {};
  // chrome.storage.local 的假实现：扩展重载后还在。传同一个对象给两次 loadWorker 就是重载前后同一份。
  const localStore = opts.localStore ?? {};
  let createFails = false;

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
        local: {
          set: (obj, cb) => {
            Object.assign(localStore, obj);
            if (cb) cb();
          },
          get: (key, cb) => cb && cb({ [key]: localStore[key] }),
          remove: (key, cb) => {
            delete localStore[key];
            if (cb) cb();
          },
        },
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
          if (createFails) throw new Error('开不了页');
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
    /** storage.local 里记下的换新代码垫的空白页。 */
    padTabsInStorage: () => (Array.isArray(localStore.padTabIds) ? [...localStore.padTabIds] : []),
    setWindows(next) {
      windows = next;
    },
    setCreateFails(next) {
      createFails = next;
    },
    /** 浏览器重新启动：走 chrome.runtime.onStartup。 */
    browserStarted() {
      for (const fn of listeners.startup ?? []) fn();
    },
    /** 页面发来的消息带上发送方地址；回 onMessage 的返回值和 sendResponse 收到的话。 */
    fromSender(msg, sender) {
      const replies = [];
      const returned = (listeners.message ?? []).map((fn) =>
        fn(msg, sender, (reply) => replies.push(reply)),
      );
      return { returned, replies };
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

  it('连接器说有新代码：手上没题就后台自开换新代码页，由那一页重载', async () => {
    const idle = await ready({ build: '1.0.0.8' });
    idle.fromBridge({ type: 'reload', version: '1.0.0.9' });
    expect(idle.created).toEqual([
      {
        url: 'chrome-extension://' + EXT_ID + '/src/reload.html?from=worker',
        active: false,
      },
    ]);
    // 重载交给那一页（它会先看要不要垫空白页），后台自己不直接重载。
    expect(idle.reloads()).toBe(0);
    // 换新代码页算本扩展自己开的。
    expect(idle.ownTabsInStorage()).toEqual([42]);
  });

  it('换新代码页开不出来：后台直接重载', async () => {
    const h = await ready({ build: '1.0.0.8' });
    h.setCreateFails(true);
    h.fromBridge({ type: 'reload', version: '1.0.0.9' });
    expect(h.reloads()).toBe(1);
  });

  it('有题在跑：不重载、不开换新代码页，回 reload-deferred 让连接器等题收完再发', async () => {
    const busy = await ready({ build: '1.0.0.8' });
    busy.fromBridge({ type: 'ask', id: 'a-1', prompt: '问一句' });
    await settle();
    const before = busy.created.length;
    busy.fromBridge({ type: 'reload', version: '1.0.0.9+abc123def456' });
    expect(busy.reloads()).toBe(0);
    expect(busy.created).toHaveLength(before);
    expect(busy.toBridge().find((m) => m.type === RELOAD_DEFERRED_TYPE)).toEqual({
      type: 'reload-deferred',
      version: '1.0.0.9+abc123def456',
      busy: 1,
    });
    // 后台脚本里那个常量和连接器认的是同一个值。
    expect(CODE).toContain("const RELOAD_DEFERRED_TYPE = '" + RELOAD_DEFERRED_TYPE + "';");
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
    // reload.js 垫完空白页（编号 99）再重载，重载前把编号报给后台；发消息的是换新代码页本身（编号 7）。
    const sent = h.fromSender(
      { type: 'own-tab', tabId: 99 },
      { tab: { id: 7 }, url: 'chrome-extension://' + EXT_ID + '/src/reload.html' },
    );
    // 记的是垫的那一页，写进 storage.local 后才回话（reload.js 等这一下再重载）。
    expect(h.padTabsInStorage()).toEqual([99]);
    expect(sent.returned).toContain(true);
    expect(sent.replies).toEqual([{ ok: true }]);
    h.setWindows([{ id: 1, tabs: [{ id: 99, url: 'chrome://newtab/' }] }]);
    h.fromBridge({ type: 'close-browser', id: 'close-7' });
    expect(h.toBridge().find((m) => m.type === 'close-browser-result')).toMatchObject({
      id: 'close-7',
      closed: true,
      userTabs: 0,
    });
    expect(h.removedWindows).toEqual([1]);
  });

  it('扩展重载清空了 storage.session：新起的后台从 storage.local 认回垫的空白页，照样关得掉', async () => {
    const localStore = {};
    const before = await ready({ build: '1.0.0.8', localStore });
    before.fromPage({ type: 'own-tab', tabId: 99 }, 7);
    // 重载：storage.session 清空（新起后台不带 ownTabs），storage.local 还在。
    const after = await ready({
      build: '1.0.0.9',
      localStore,
      windows: [{ id: 1, tabs: [{ id: 99, url: 'chrome://newtab/' }] }],
    });
    expect(after.ownTabsInStorage()).toEqual([]);
    after.fromBridge({ type: 'close-browser', id: 'close-8' });
    expect(after.toBridge().find((m) => m.type === 'close-browser-result')).toMatchObject({
      id: 'close-8',
      closed: true,
      userTabs: 0,
    });
    expect(after.removedWindows).toEqual([1]);
  });

  it('浏览器重新启动：上次垫的空白页编号作废（新页会重用编号），那页算用户的，不关', async () => {
    const h = await ready({
      build: '1.0.0.9',
      localStore: { padTabIds: [99] },
      windows: [{ id: 1, tabs: [{ id: 99, url: 'chrome://newtab/' }] }],
    });
    h.browserStarted();
    expect(h.padTabsInStorage()).toEqual([]);
    h.fromBridge({ type: 'close-browser', id: 'close-9' });
    expect(h.toBridge().find((m) => m.type === 'close-browser-result')).toMatchObject({
      closed: false,
      reason: 'user-tabs',
      userTabs: 1,
    });
    expect(h.removedWindows).toEqual([]);
  });

  it('记过的垫页编号上已经不是空白页（用户在那页打开了网页）：算用户的页，不关', async () => {
    const h = await ready({
      build: '1.0.0.9',
      localStore: { padTabIds: [99] },
      windows: [{ id: 1, tabs: [{ id: 99, url: 'https://example.com/' }] }],
    });
    h.fromBridge({ type: 'close-browser', id: 'close-10' });
    expect(h.toBridge().find((m) => m.type === 'close-browser-result')).toMatchObject({
      closed: false,
      reason: 'user-tabs',
    });
  });

  it('不是本扩展的页发来的垫页消息：不记', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromSender(
      { type: 'own-tab', tabId: 5 },
      { tab: { id: 5 }, url: 'https://gemini.google.com/app' },
    );
    expect(h.padTabsInStorage()).toEqual([]);
    expect(h.ownTabsInStorage()).toEqual([]);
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

describe('Gemini service worker：附件', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // 'aGVsbG8=' 是 hello（5 字节），'IHdvcmxk' 是 " world"（6 字节）。
  const FILES = [{ name: 'a.txt', mime: 'text/plain', size: 11, chunks: 2 }];

  it('握手报认附件：连接器只给报了这个能力的扩展派带附件的题', async () => {
    const h = await ready({ build: '1.0.0.9' });
    expect(h.toBridge().find((m) => m.type === 'hello').features).toEqual(['files']);
  });

  it('附件分段收齐才把题交给页面，页面拿到清单和上传时限，只认这件自己的页来要分段', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromBridge({
      type: 'ask',
      id: 'f-1',
      prompt: '看附件',
      files: FILES,
      uploadTimeoutMs: 90000,
    });
    h.fromBridge({ type: 'ask-file', id: 'f-1', file: 0, seq: 1, data: 'IHdvcmxk' });
    await settle(1000);
    // 还差一段：页开了，题先不交。
    expect(h.created).toHaveLength(1);
    expect(h.delivered).toEqual([]);

    h.fromBridge({ type: 'ask-file', id: 'f-1', file: 0, seq: 0, data: 'aGVsbG8=' });
    await settle(500);
    const sent = h.delivered.find((d) => d.msg.id === 'f-1');
    expect(sent.msg.files).toEqual(FILES);
    expect(sent.msg.uploadTimeoutMs).toBe(90000);

    const own = h.fromSender(
      { type: 'ask-file-chunk', id: 'f-1', file: 0, seq: 0 },
      { tab: { id: 42 } },
    );
    expect(own.replies).toEqual([{ ok: true, data: 'aGVsbG8=' }]);
    const other = h.fromSender(
      { type: 'ask-file-chunk', id: 'f-1', file: 0, seq: 1 },
      { tab: { id: 99 } },
    );
    expect(other.replies).toEqual([{ ok: false }]);
    const missing = h.fromSender(
      { type: 'ask-file-chunk', id: 'f-1', file: 0, seq: 5 },
      { tab: { id: 42 } },
    );
    expect(missing.replies).toEqual([{ ok: false }]);
  });

  it('附件一分钟没传齐：判失败写明原因、关掉开的页，不交给页面', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromBridge({
      type: 'ask',
      id: 'f-2',
      prompt: '看附件',
      files: FILES,
      uploadTimeoutMs: 90000,
    });
    h.fromBridge({ type: 'ask-file', id: 'f-2', file: 0, seq: 0, data: 'aGVsbG8=' });
    await settle(59_000);
    expect(h.toBridge().some((m) => m.type === 'error')).toBe(false);
    await settle(1_500);
    expect(h.toBridge().find((m) => m.type === 'error')).toEqual({
      type: 'error',
      id: 'f-2',
      reason: 'attach-failed：附件 60 秒内没从连接器传完，这件没在跑',
    });
    expect(h.removedTabs).toEqual([42]);
    expect(h.delivered).toEqual([]);
  });

  it('拼回来大小对不上：当场判失败', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromBridge({ type: 'ask', id: 'f-3', prompt: '看附件', files: FILES });
    h.fromBridge({ type: 'ask-file', id: 'f-3', file: 0, seq: 0, data: 'aGVsbG8=' });
    h.fromBridge({ type: 'ask-file', id: 'f-3', file: 0, seq: 1, data: 'aGVsbG8=' });
    expect(h.toBridge().find((m) => m.type === 'error').reason).toContain('大小对不上');
  });

  it('超过单条上限的帧不认：这一段算没收到', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromBridge({
      type: 'ask',
      id: 'f-4',
      prompt: '看附件',
      files: [{ name: 'b.bin', mime: 'application/octet-stream', size: 3, chunks: 1 }],
    });
    h.fromBridge({ type: 'ask-file', id: 'f-4', file: 0, seq: 0, data: 'A'.repeat(1024 * 1024) });
    await settle(1000);
    expect(h.delivered).toEqual([]);
    await settle(60_000);
    expect(h.toBridge().find((m) => m.type === 'error').reason).toContain('没从连接器传完');
  });

  it('附件清单看不懂：当场判失败，不开页', async () => {
    const h = await ready({ build: '1.0.0.9' });
    h.fromBridge({ type: 'ask', id: 'f-5', prompt: '看附件', files: [{ name: '', size: 1 }] });
    expect(h.toBridge().find((m) => m.type === 'error')).toEqual({
      type: 'error',
      id: 'f-5',
      reason: 'attach-failed：附件清单看不懂，这件没在跑',
    });
    expect(h.created).toEqual([]);
  });

  it('后台的常量和连接器的同一个值', async () => {
    const shared = await import('../../connector/attachments.mjs');
    expect(CODE).toContain("const ASK_FILE_TYPE = '" + shared.ASK_FILE_TYPE + "';");
    expect(CODE).toContain("const FILES_FEATURE = '" + shared.FILES_FEATURE + "';");
    expect(shared.FRAME_MAX_BYTES).toBe(1024 * 1024);
    expect(CODE).toContain('const FRAME_MAX_BYTES = 1024 * 1024;');
  });
});

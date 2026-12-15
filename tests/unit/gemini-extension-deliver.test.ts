import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 这个文件专测 chrome.tabs.get 这类异步回调：回调一律用 setTimeout 派发，
// 复现真实扩展里「回调还没来」的时刻，防止再把异步回调当同步读。
const CODE = readFileSync(
  new URL('../../plugins/gemini-bridge/extension/src/service-worker.js', import.meta.url),
  'utf8',
);

interface HostMessage {
  type: string;
  id?: string;
  reason?: string;
}

interface Delivered {
  tabId: number;
  msg: { type: string; id?: string; prompt?: string };
}

interface Harness {
  host: HostMessage[];
  delivered: Delivered[];
  getCalls: number[];
  emitAsk(job: { id: string; prompt: string }): void;
  reloads: number[];
  setTabStatus(status: string): void;
  setGetError(flag: boolean): void;
  /** 内容脚本还没注入：sendMessage 回 lastError。 */
  setContentReady(flag: boolean): void;
  setDiscarded(flag: boolean): void;
}

const BOOTSTRAP =
  "self.FENG_BRIDGE = { url: 'ws://127.0.0.1:32275/gemini-bridge', token: 'TOKEN' };";

function loadWorker(opts: { tabStatus?: string } = {}): Harness {
  const host: HostMessage[] = [];
  const delivered: Delivered[] = [];
  const getCalls: number[] = [];
  let tabStatus = opts.tabStatus ?? 'complete';
  let getError = false;
  let contentReady = true;
  let discarded = false;
  const reloads: number[] = [];
  const listeners: Record<string, ((...args: unknown[]) => void)[]> = {};
  const on = (name: string) => (fn: (...args: unknown[]) => void) => {
    (listeners[name] ||= []).push(fn);
  };

  const runtime: Record<string, unknown> = {
    id: 'ext-id',
    lastError: undefined,
    getURL: (p: string) => 'chrome-extension://ext-id/' + p,
    getManifest: () => ({ version: '1.0.0' }),
    onMessage: { addListener: on('message') },
    onInstalled: { addListener: on('installed') },
    onStartup: { addListener: on('startup') },
    sendMessage: () => undefined,
  };

  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    static instances: FakeWebSocket[] = [];
    readyState = 1;
    onopen: ((e?: unknown) => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onerror: ((e?: unknown) => void) | null = null;
    onclose: ((e?: unknown) => void) | null = null;
    constructor(public url: string) {
      FakeWebSocket.instances.push(this);
    }
    send(raw: string) {
      host.push(JSON.parse(raw) as HostMessage);
    }
    close() {
      /* 测试不断线 */
    }
  }
  FakeWebSocket.instances = [];

  const chromeApi = {
    runtime,
    storage: { local: { set: () => undefined } },
    alarms: { create: () => undefined, onAlarm: { addListener: on('alarm') } },
    tabs: {
      create: (_info: unknown, cb: (tab: { id: number }) => void) => {
        setTimeout(() => cb({ id: 42 }), 0);
      },
      get: (
        id: number,
        cb: (tab?: { id: number; status: string; discarded?: boolean }) => void,
      ) => {
        getCalls.push(id);
        setTimeout(() => {
          if (getError) {
            // 真 Chrome 只在回调执行期间给 lastError，回调返回就清掉。
            runtime['lastError'] = { message: 'No tab with id: ' + id };
            cb(undefined);
            runtime['lastError'] = undefined;
            return;
          }
          cb({ id, status: tabStatus, discarded });
        }, 0);
      },
      sendMessage: (id: number, msg: Delivered['msg'], cb?: () => void) => {
        if (!contentReady) {
          // 真 Chrome：接收端不在时回调里给 lastError。
          if (cb)
            setTimeout(() => {
              runtime['lastError'] = { message: 'Receiving end does not exist.' };
              cb();
              runtime['lastError'] = undefined;
            }, 0);
          return;
        }
        delivered.push({ tabId: id, msg });
        if (cb) setTimeout(cb, 0);
      },
      update: (_id: number, _props: unknown, cb?: () => void) => {
        if (cb) setTimeout(cb, 0);
      },
      reload: (id: number, cb?: () => void) => {
        reloads.push(id);
        discarded = false;
        tabStatus = 'loading';
        if (cb) setTimeout(cb, 0);
      },
      remove: () => undefined,
      onRemoved: { addListener: on('removed') },
    },
  };

  const context: Record<string, unknown> = {
    self: {},
    Date,
    Promise,
    JSON,
    Math,
    Error,
    encodeURIComponent,
    setTimeout: (fn: (...a: unknown[]) => void, ms: number) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id: unknown) => globalThis.clearTimeout(id as never),
    setInterval: (fn: (...a: unknown[]) => void, ms: number) => globalThis.setInterval(fn, ms),
    clearInterval: (id: unknown) => globalThis.clearInterval(id as never),
    importScripts: () => {
      (context['self'] as { FENG_BRIDGE?: unknown }).FENG_BRIDGE = {
        url: 'ws://127.0.0.1:32275/gemini-bridge',
        token: 'TOKEN',
      };
    },
    fetch: () =>
      Promise.resolve({
        ok: true,
        text: () => Promise.resolve(BOOTSTRAP),
      }),
    WebSocket: FakeWebSocket,
    chrome: chromeApi,
  };

  runInNewContext(CODE, context);

  return {
    host,
    delivered,
    getCalls,
    reloads,
    emitAsk(job) {
      FakeWebSocket.instances[0]?.onmessage?.({
        data: JSON.stringify({ type: 'ask', ...job }),
      });
    },
    setTabStatus(status) {
      tabStatus = status;
    },
    setGetError(flag) {
      getError = flag;
    },
    setContentReady(flag) {
      contentReady = flag;
    },
    setDiscarded(flag) {
      discarded = flag;
    },
  };
}

const asks = (h: Harness, id: string) => h.delivered.filter((d) => d.msg.id === id);
const errors = (h: Harness) => h.host.filter((m) => m.type === 'error');

describe('Gemini service worker：deliverWithRetry 等异步回调', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('tabs.get 回调异步到达时也按 complete 投递，加载中不提前送（加载完页面会重建输入框）', async () => {
    const h = loadWorker({ tabStatus: 'loading' });
    await vi.advanceTimersByTimeAsync(10);
    h.emitAsk({ id: '1', prompt: '你好' });

    // 页面还在加载：查过标签页，但不投递、也不提前报错；脚本已注入也不送。
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.getCalls.length).toBeGreaterThan(0);
    expect(asks(h, '1')).toEqual([]);
    expect(errors(h)).toEqual([]);

    h.setTabStatus('complete');
    await vi.advanceTimersByTimeAsync(1000);
    expect(asks(h, '1')).toHaveLength(1);
    expect(errors(h)).toEqual([]);
  });

  it('被浏览器丢弃的页重载一次，加载出来就投递', async () => {
    const h = loadWorker({ tabStatus: 'unloaded' });
    await vi.advanceTimersByTimeAsync(10);
    h.setDiscarded(true);
    h.emitAsk({ id: '5', prompt: '丢弃' });
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.reloads).toEqual([42]);
    expect(asks(h, '5')).toEqual([]);
    h.setTabStatus('complete');
    await vi.advanceTimersByTimeAsync(1000);
    expect(asks(h, '5')).toHaveLength(1);
    expect(errors(h)).toEqual([]);
  });

  it('回调还没来的那一刻不判状态：complete 的页面也能投递', async () => {
    const h = loadWorker({ tabStatus: 'complete' });
    await vi.advanceTimersByTimeAsync(10);
    h.emitAsk({ id: '2', prompt: '异步' });

    // create 的回调也是异步的，这一刻还没开始查标签页。
    expect(h.getCalls).toEqual([]);
    await vi.advanceTimersByTimeAsync(10);
    expect(h.getCalls.length).toBe(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(asks(h, '2')).toHaveLength(1);
    expect(errors(h)).toEqual([]);
  });

  it('tabs.get 回调里的 lastError 在回调内检查，查不到会重试而不是直接判没加载完', async () => {
    const h = loadWorker({ tabStatus: 'complete' });
    await vi.advanceTimersByTimeAsync(10);
    h.setGetError(true);
    h.emitAsk({ id: '3', prompt: '查不到' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(asks(h, '3')).toEqual([]);
    expect(errors(h)).toEqual([]);

    h.setGetError(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(asks(h, '3')).toHaveLength(1);
    expect(errors(h)).toEqual([]);
  });

  it('页面一直没加载完：到 60 秒才报一次 no-page:not-loaded，带上标签页状态', async () => {
    const h = loadWorker({ tabStatus: 'loading' });
    await vi.advanceTimersByTimeAsync(10);
    h.emitAsk({ id: '4', prompt: '卡住' });
    await vi.advanceTimersByTimeAsync(50000);
    expect(errors(h)).toEqual([]);

    await vi.advanceTimersByTimeAsync(15000);
    expect(errors(h)).toEqual([
      { type: 'error', id: '4', reason: 'no-page:not-loaded（标签页状态=loading，等了 60 秒）' },
    ]);
  });

  it('页面 complete 了脚本还不应答：报 no-page:content-not-ready', async () => {
    const h = loadWorker({ tabStatus: 'complete' });
    await vi.advanceTimersByTimeAsync(10);
    h.setContentReady(false);
    h.emitAsk({ id: '6', prompt: '没脚本' });
    await vi.advanceTimersByTimeAsync(65000);
    expect(errors(h)).toEqual([
      {
        type: 'error',
        id: '6',
        reason: 'no-page:content-not-ready（标签页状态=complete，等了 60 秒）',
      },
    ]);
  });
});

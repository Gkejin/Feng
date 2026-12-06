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
  setTabStatus(status: string): void;
  setGetError(flag: boolean): void;
}

const BOOTSTRAP =
  "self.FENG_BRIDGE = { url: 'ws://127.0.0.1:32275/gemini-bridge', token: 'TOKEN' };";

function loadWorker(opts: { tabStatus?: string } = {}): Harness {
  const host: HostMessage[] = [];
  const delivered: Delivered[] = [];
  const getCalls: number[] = [];
  let tabStatus = opts.tabStatus ?? 'complete';
  let getError = false;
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
      get: (id: number, cb: (tab?: { id: number; status: string }) => void) => {
        getCalls.push(id);
        setTimeout(() => {
          if (getError) {
            // 真 Chrome 只在回调执行期间给 lastError，回调返回就清掉。
            runtime['lastError'] = { message: 'No tab with id: ' + id };
            cb(undefined);
            runtime['lastError'] = undefined;
            return;
          }
          cb({ id, status: tabStatus });
        }, 0);
      },
      sendMessage: (id: number, msg: Delivered['msg'], cb?: () => void) => {
        delivered.push({ tabId: id, msg });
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
  };
}

const asks = (h: Harness, id: string) => h.delivered.filter((d) => d.msg.id === id);
const errors = (h: Harness) => h.host.filter((m) => m.type === 'error');

describe('Gemini service worker：deliverWithRetry 等异步回调', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('tabs.get 回调异步到达时也按 complete 投递，不报 no-page:not-loaded', async () => {
    const h = loadWorker({ tabStatus: 'loading' });
    await vi.advanceTimersByTimeAsync(10);
    h.emitAsk({ id: '1', prompt: '你好' });

    // 页面还在加载：查过标签页，但不投递、也不提前报错。
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.getCalls.length).toBeGreaterThan(0);
    expect(asks(h, '1')).toEqual([]);
    expect(errors(h)).toEqual([]);

    h.setTabStatus('complete');
    await vi.advanceTimersByTimeAsync(1000);
    expect(asks(h, '1')).toHaveLength(1);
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

  it('页面一直没加载完时，到 60 秒才报一次 no-page:not-loaded', async () => {
    const h = loadWorker({ tabStatus: 'loading' });
    await vi.advanceTimersByTimeAsync(10);
    h.emitAsk({ id: '4', prompt: '卡住' });
    await vi.advanceTimersByTimeAsync(50000);
    expect(errors(h)).toEqual([]);

    await vi.advanceTimersByTimeAsync(15000);
    expect(errors(h)).toEqual([{ type: 'error', id: '4', reason: 'no-page:not-loaded' }]);
  });
});

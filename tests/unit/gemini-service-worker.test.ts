import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CODE = readFileSync(
  new URL('../../plugins/gemini-bridge/extension/src/service-worker.js', import.meta.url),
  'utf8',
);

interface Harness {
  sockets: string[];
  sent: Array<{ tabId: number; msg: { type: string; id?: string; prompt?: string } }>;
  fetches: string[];
  getCalls: number[];
  emitAsk(job: { id: string; prompt: string }): void;
  setTabStatus(status: string): void;
}

function loadWorker(opts: {
  cachedToken?: string;
  freshToken?: string;
  tabStatus?: string;
}): Harness {
  const sockets: string[] = [];
  const sent: Harness['sent'] = [];
  const fetches: string[] = [];
  const getCalls: number[] = [];
  let tabStatus = opts.tabStatus ?? 'complete';
  const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
  const on = (name: string) => (fn: (...args: unknown[]) => void) => {
    (listeners[name] ||= []).push(fn);
  };

  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    static instances: FakeWebSocket[] = [];
    readyState = 0;
    onopen: ((e?: unknown) => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onerror: ((e?: unknown) => void) | null = null;
    onclose: ((e?: unknown) => void) | null = null;
    constructor(url: string) {
      sockets.push(url);
      FakeWebSocket.instances.push(this);
    }
    send(_data: string) {}
    close() {}
  }
  FakeWebSocket.instances = [];

  const bootstrap = (token: string) =>
    "self.FENG_BRIDGE = { url: 'ws://127.0.0.1:32275/gemini-bridge', token: '" + token + "' };";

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
      if (opts.cachedToken) {
        (context['self'] as { FENG_BRIDGE?: unknown }).FENG_BRIDGE = {
          url: 'ws://127.0.0.1:32275/gemini-bridge',
          token: opts.cachedToken,
        };
      }
    },
    fetch: (url: string) => {
      fetches.push(url);
      const token = opts.freshToken === undefined ? (opts.cachedToken ?? null) : opts.freshToken;
      return Promise.resolve({
        ok: true,
        text: () => Promise.resolve(token === null ? '' : bootstrap(token)),
      });
    },
    WebSocket: FakeWebSocket,
    chrome: {
      runtime: {
        id: 'ext-id',
        lastError: undefined,
        getURL: (p: string) => 'chrome-extension://ext-id/' + p,
        getManifest: () => ({ version: '1.0.0' }),
        onMessage: { addListener: on('message') },
        onInstalled: { addListener: on('installed') },
        onStartup: { addListener: on('startup') },
        sendMessage: () => undefined,
      },
      storage: { local: { set: () => undefined } },
      alarms: { create: () => undefined, onAlarm: { addListener: on('alarm') } },
      tabs: {
        create: (_info: unknown, cb: (tab: { id: number }) => void) => cb({ id: 42 }),
        get: (id: number, cb: (tab: { id: number; status: string }) => void) => {
          getCalls.push(id);
          cb({ id, status: tabStatus });
        },
        sendMessage: (id: number, msg: Harness['sent'][number]['msg'], cb: () => void) => {
          sent.push({ tabId: id, msg });
          if (cb) cb();
        },
        remove: () => undefined,
        onRemoved: { addListener: on('removed') },
      },
    },
  };

  runInNewContext(CODE, context);

  return {
    sockets,
    sent,
    fetches,
    getCalls,
    emitAsk(job) {
      const ws = FakeWebSocket.instances[0];
      if (ws && ws.onmessage) ws.onmessage({ data: JSON.stringify({ type: 'ask', ...job }) });
    },
    setTabStatus(status) {
      tabStatus = status;
    },
  };
}

async function settle() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await vi.advanceTimersByTimeAsync(50);
}

describe('Gemini service worker：启动读口令 / 页面加载完再投递', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('启动先读新口令并用新口令连接', async () => {
    const h = loadWorker({ cachedToken: 'STALE_OLD', freshToken: 'FRESH_NEW' });
    await settle();
    expect(h.fetches.length).toBeGreaterThan(0);
    expect(h.sockets.some((u) => u.indexOf('FRESH_NEW') !== -1)).toBe(true);
    expect(h.sockets.some((u) => u.indexOf('STALE_OLD') !== -1)).toBe(false);
  });

  it('页面未加载完先不投递，complete 后才投递', async () => {
    const h = loadWorker({ cachedToken: 'TOKEN', freshToken: 'TOKEN', tabStatus: 'loading' });
    await settle();
    h.emitAsk({ id: '1', prompt: '你好' });
    expect(h.getCalls.length).toBeGreaterThan(0);
    expect(h.sent.filter((s) => s.msg.type === 'ask')).toEqual([]);
    h.setTabStatus('complete');
    await vi.advanceTimersByTimeAsync(700);
    expect(h.sent.some((s) => s.msg.type === 'ask' && s.msg.id === '1')).toBe(true);
  });
});

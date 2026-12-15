/*
 * 风 · Gemini 助手两个小页面脚本的单测：
 * page-visible.js —— 只在风开的题目页（#feng-job=<开页时间>-<一次性串>，十分钟内有效）里让页面当自己可见、
 * 隐藏时动画和空闲回调用定时器顶上；只生效一次，转回可见或页面卸载时把兜底定时器清掉；
 * reload.js —— 换新代码页：每个版本只重载一次，只剩它一页时先垫空白页。
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const VISIBLE_CODE = readFileSync(new URL('./page-visible.js', import.meta.url), 'utf8');
const RELOAD_CODE = readFileSync(new URL('./reload.js', import.meta.url), 'utf8');

// 一个固定的「现在」：时效按它算，别跟着真实时间漂。
const NOW = 1765000000000;
const TOKEN_HEX = 'a'.repeat(32);

/** 后台开页时写进地址的一次性串：<36 进制开页时间>-<32 位十六进制随机串>。 */
function jobHash(issuedAt) {
  return '#feng-job=' + issuedAt.toString(36) + '-' + TOKEN_HEX;
}

/**
 * 假页面：document 真隐藏；原生 requestAnimationFrame / requestIdleCallback 只记调用、不执行。
 * run() 在同一个页面上再跑一遍脚本，用来模拟扩展重载后脚本再注入一次。
 */
function makePage(hash, opts = {}) {
  class Document {}
  Object.defineProperty(Document.prototype, 'hidden', {
    configurable: true,
    get() {
      return this.reallyHidden;
    },
  });
  Object.defineProperty(Document.prototype, 'visibilityState', {
    configurable: true,
    get() {
      return this.reallyHidden ? 'hidden' : 'visible';
    },
  });
  Document.prototype.hasFocus = function () {
    return false;
  };
  const document = new Document();
  document.reallyHidden = opts.reallyHidden ?? true;
  const attrs = {};
  document.documentElement = {
    setAttribute: (k, v) => {
      attrs[k] = v;
    },
    getAttribute: (k) => attrs[k] ?? null,
  };
  const captured = [];
  document.addEventListener = (type, fn, capture) => captured.push({ type, fn, capture });
  const windowListeners = [];
  const native = { raf: [], idle: [] };
  // 每次 setTimeout 要等多少毫秒：看兜底多久轮一次。
  const delays = [];
  // 回调里抛的错只该进 console.error，不该变成页面级错误。
  const errors = [];
  const clock = { now: opts.now ?? NOW };
  const window = {
    requestAnimationFrame: (cb) => {
      native.raf.push(cb);
      return 7;
    },
    cancelAnimationFrame: () => undefined,
    requestIdleCallback: (cb) => {
      native.idle.push(cb);
      return 9;
    },
    cancelIdleCallback: () => undefined,
    addEventListener: (type, fn) => windowListeners.push({ type, fn }),
  };
  const context = {
    Document,
    document,
    window,
    location: { hash },
    Map,
    Object,
    String,
    Math,
    Date: { now: () => clock.now },
    setTimeout: (fn, ms) => {
      delays.push(ms);
      return globalThis.setTimeout(fn, ms);
    },
    clearTimeout: (id) => globalThis.clearTimeout(id),
    performance: { now: () => clock.now },
    console: { error: (...args) => errors.push(args) },
  };
  const run = () => runInNewContext(VISIBLE_CODE, context);
  run();
  return {
    document,
    window,
    native,
    attrs,
    captured,
    windowListeners,
    delays,
    errors,
    clock,
    run,
  };
}

describe('page-visible.js：题目页当作可见', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('不是风的题目页（地址不带串）：什么都不改', () => {
    const p = makePage('');
    expect(p.document.visibilityState).toBe('hidden');
    expect(p.document.hidden).toBe(true);
    expect(p.document.hasFocus()).toBe(false);
    expect(p.attrs['data-feng-visible']).toBeUndefined();
    expect(p.window.requestAnimationFrame(() => undefined)).toBe(7);
    expect(p.native.raf).toHaveLength(1);
  });

  it('只有旧的 #feng-job、没有一次性串：不生效', () => {
    const p = makePage('#feng-job');
    expect(p.document.visibilityState).toBe('hidden');
    expect(p.document.hidden).toBe(true);
    expect(p.attrs['data-feng-visible']).toBeUndefined();
    expect(p.window.requestAnimationFrame(() => undefined)).toBe(7);
    expect(p.native.raf).toHaveLength(1);
  });

  it('串过时了（历史、补全、书签里翻出来的旧地址）：不生效', () => {
    const p = makePage(jobHash(NOW - 11 * 60 * 1000), { now: NOW });
    expect(p.document.visibilityState).toBe('hidden');
    expect(p.document.hidden).toBe(true);
    expect(p.document.hasFocus()).toBe(false);
    expect(p.attrs['data-feng-visible']).toBeUndefined();
    expect(p.window.requestAnimationFrame(() => undefined)).toBe(7);
    expect(p.native.raf).toHaveLength(1);
  });

  it('刚开的题目页：读到的一直是可见、有焦点，留下生效记号，拦住「切到后台」的通知', () => {
    const p = makePage(jobHash(NOW), { now: NOW });
    expect(p.document.visibilityState).toBe('visible');
    expect(p.document.hidden).toBe(false);
    expect(p.document.hasFocus()).toBe(true);
    expect(p.attrs['data-feng-visible']).toBe('1');
    const guard = p.captured.find((c) => c.type === 'visibilitychange');
    expect(guard.capture).toBe(true);
    const event = { stopImmediatePropagation: vi.fn() };
    guard.fn(event);
    expect(event.stopImmediatePropagation).toHaveBeenCalled();
  });

  it('扩展重载后脚本再跑一遍：只生效一次，兜底仍然管用', async () => {
    const p = makePage(jobHash(NOW), { now: NOW });
    p.run();
    expect(p.attrs['data-feng-visible']).toBe('1');
    // 只装一次：监听没有重复挂上。
    expect(p.captured.filter((c) => c.type === 'visibilitychange')).toHaveLength(1);
    expect(p.windowListeners).toHaveLength(1);
    const frames = [];
    const id = p.window.requestAnimationFrame((t) => frames.push(t));
    expect(id).toBeLessThan(0);
    expect(p.native.raf).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(20);
    expect(frames).toEqual([NOW]);
  });

  it('真隐藏时动画回调改用定时器跑，取消也管用；真可见时交回浏览器自己的', async () => {
    const p = makePage(jobHash(NOW), { now: NOW });
    const frames = [];
    const id = p.window.requestAnimationFrame((t) => frames.push(t));
    expect(id).toBeLessThan(0);
    const cancelled = p.window.requestAnimationFrame(() => frames.push('不该跑'));
    p.window.cancelAnimationFrame(cancelled);
    await vi.advanceTimersByTimeAsync(20);
    expect(frames).toEqual([NOW]);
    expect(p.native.raf).toHaveLength(0);

    p.document.reallyHidden = false;
    expect(p.window.requestAnimationFrame(() => undefined)).toBe(7);
    expect(p.window.requestIdleCallback(() => undefined)).toBe(9);
    expect(p.native.raf).toHaveLength(1);
    expect(p.native.idle).toHaveLength(1);
  });

  it('空闲回调不再 1 毫秒一轮：余量按真跑掉的时间报，用完报 0', async () => {
    const p = makePage(jobHash(NOW), { now: NOW });
    const seen = [];
    p.window.requestIdleCallback((deadline) => {
      seen.push({ didTimeout: deadline.didTimeout, left: deadline.timeRemaining() });
      p.clock.now += 30;
      seen.push({ left: deadline.timeRemaining() });
      p.clock.now += 30;
      seen.push({ left: deadline.timeRemaining() });
    });
    expect(p.delays).toEqual([50]);
    await vi.advanceTimersByTimeAsync(40);
    expect(seen).toEqual([]);
    await vi.advanceTimersByTimeAsync(20);
    expect(seen).toEqual([{ didTimeout: false, left: 50 }, { left: 20 }, { left: 0 }]);
  });

  it('回调报错只进 console.error，不重抛成页面级错误', async () => {
    const p = makePage(jobHash(NOW), { now: NOW });
    p.window.requestAnimationFrame(() => {
      throw new Error('帧里报错');
    });
    p.window.requestIdleCallback(() => {
      throw new Error('空闲里报错');
    });
    await vi.advanceTimersByTimeAsync(80);
    expect(p.errors.map((e) => e[1].message)).toEqual(['帧里报错', '空闲里报错']);
  });

  it('转回可见：清掉还在排队的兜底定时器', async () => {
    const p = makePage(jobHash(NOW), { now: NOW });
    const frames = [];
    p.window.requestAnimationFrame(() => frames.push('不该跑'));
    const idle = [];
    p.window.requestIdleCallback(() => idle.push('不该跑'));
    p.document.reallyHidden = false;
    const guard = p.captured.find((c) => c.type === 'visibilitychange');
    guard.fn({ stopImmediatePropagation: vi.fn() });
    await vi.advanceTimersByTimeAsync(100);
    expect(frames).toEqual([]);
    expect(idle).toEqual([]);
    expect(p.window.requestAnimationFrame(() => undefined)).toBe(7);
  });

  it('页面卸载（pagehide）：清掉还在排队的兜底定时器', async () => {
    const p = makePage(jobHash(NOW), { now: NOW });
    const frames = [];
    p.window.requestAnimationFrame(() => frames.push('不该跑'));
    const hide = p.windowListeners.find((l) => l.type === 'pagehide');
    hide.fn();
    await vi.advanceTimersByTimeAsync(100);
    expect(frames).toEqual([]);
  });
});

/** 假的扩展页环境：记下重载、开的空白页、本页换成什么。 */
function loadReload(opts) {
  const calls = { reloads: 0, created: [], updated: [], stored: {} };
  const storage = { ...(opts.stored ?? {}) };
  const chrome = {
    runtime: {
      getManifest: () => ({ version: opts.version }),
      reload: () => {
        calls.reloads += 1;
      },
    },
    storage: {
      local: {
        get: (key, cb) => cb({ [key]: storage[key] }),
        set: (obj, cb) => {
          Object.assign(storage, obj);
          Object.assign(calls.stored, obj);
          cb();
        },
      },
    },
    tabs: {
      query: (info, cb) => cb(opts.tabs ?? [{ id: 1 }]),
      create: (info, cb) => {
        calls.created.push(info);
        cb({ id: 99 });
      },
      getCurrent: (cb) => cb({ id: 1 }),
      update: (id, info) => calls.updated.push({ id, info }),
    },
  };
  chrome.runtime.getURL = (path) => 'chrome-extension://ext/' + path;
  // 磁盘上的清单：没给 disk 就当读不到（老环境），按已加载的那份算。
  const fetch = () =>
    opts.disk === undefined
      ? Promise.reject(new Error('读不到'))
      : Promise.resolve({ json: () => Promise.resolve({ version: opts.disk }) });
  runInNewContext(RELOAD_CODE, { chrome, Array, String, fetch });
  return calls;
}

/** 等 fetch 的几层 then 跑完。 */
async function flush() {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe('reload.js：换新代码页', () => {
  it('磁盘上是新代码、还没为它重载过：记下磁盘那一版再重载；只剩这一页时先垫空白页', async () => {
    const calls = loadReload({ version: '1.0.0.9', disk: '1.0.0.10', tabs: [{ id: 1 }] });
    await flush();
    expect(calls.stored).toEqual({ reloadedForVersion: '1.0.0.10' });
    expect(calls.created).toEqual([{ url: 'chrome://newtab/', active: false }]);
    expect(calls.reloads).toBe(1);
  });

  it('还有别的页：不垫空白页，直接重载', async () => {
    const calls = loadReload({
      version: '1.0.0.9',
      disk: '1.0.0.10',
      tabs: [{ id: 1 }, { id: 2 }],
    });
    await flush();
    expect(calls.created).toEqual([]);
    expect(calls.reloads).toBe(1);
  });

  it('已经为磁盘这一版重载过（重载了还是旧代码）：不再来回重载，本页换成新标签页', async () => {
    const calls = loadReload({
      version: '1.0.0.9',
      disk: '1.0.0.10',
      stored: { reloadedForVersion: '1.0.0.10' },
    });
    await flush();
    expect(calls.reloads).toBe(0);
    expect(calls.updated).toEqual([{ id: 1, info: { url: 'chrome://newtab/' } }]);
  });

  it('磁盘和正在跑的是同一份：多打开一次也不重载、不改记号，下回有新代码照样能换（2026-12-15）', async () => {
    const spare = loadReload({
      version: '1.0.0.9',
      disk: '1.0.0.9',
      stored: { reloadedForVersion: '1.0.0.8' },
    });
    await flush();
    expect(spare.reloads).toBe(0);
    expect(spare.stored).toEqual({});
    // 下回磁盘上换成新代码：记号还是旧的，照样重载。
    const next = loadReload({
      version: '1.0.0.9',
      disk: '1.0.0.10',
      stored: { reloadedForVersion: '1.0.0.8' },
    });
    await flush();
    expect(next.reloads).toBe(1);
  });

  it('读不到磁盘清单：按已加载的那份记号，每版只重载一次', async () => {
    const first = loadReload({ version: '1.0.0.9' });
    await flush();
    expect(first.reloads).toBe(1);
    const again = loadReload({ version: '1.0.0.9', stored: { reloadedForVersion: '1.0.0.9' } });
    await flush();
    expect(again.reloads).toBe(0);
  });
});

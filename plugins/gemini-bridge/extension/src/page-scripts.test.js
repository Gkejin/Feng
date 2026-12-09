/*
 * 风 · Gemini 助手两个小页面脚本的单测：
 * page-visible.js —— 只在风的题目页（#feng-job）里让页面当自己可见、隐藏时动画和空闲回调用定时器顶上；
 * reload.js —— 换新代码页：每个版本只重载一次，只剩它一页时先垫空白页。
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const VISIBLE_CODE = readFileSync(new URL('./page-visible.js', import.meta.url), 'utf8');
const RELOAD_CODE = readFileSync(new URL('./reload.js', import.meta.url), 'utf8');

/** 假页面：document 真隐藏；原生 requestAnimationFrame / requestIdleCallback 只记调用、不执行。 */
function loadVisible(hash) {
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
  document.reallyHidden = true;
  const attrs = {};
  document.documentElement = {
    setAttribute: (k, v) => {
      attrs[k] = v;
    },
    getAttribute: (k) => attrs[k] ?? null,
  };
  const captured = [];
  document.addEventListener = (type, fn, capture) => captured.push({ type, fn, capture });
  const native = { raf: [], idle: [] };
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
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id),
    performance: { now: () => 1000 },
  };
  runInNewContext(VISIBLE_CODE, context);
  return { document, window, native, attrs, captured };
}

describe('page-visible.js：题目页当作可见', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('不是风的题目页（地址不带 #feng-job）：什么都不改', () => {
    const p = loadVisible('');
    expect(p.document.visibilityState).toBe('hidden');
    expect(p.document.hidden).toBe(true);
    expect(p.document.hasFocus()).toBe(false);
    expect(p.attrs['data-feng-visible']).toBeUndefined();
    p.window.requestAnimationFrame(() => undefined);
    expect(p.native.raf).toHaveLength(1);
  });

  it('题目页：读到的一直是可见、有焦点，留下生效记号，拦住「切到后台」的通知', () => {
    const p = loadVisible('#feng-job');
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

  it('真隐藏时动画回调和空闲回调改用定时器跑，取消也管用；真可见时交回浏览器自己的', async () => {
    const p = loadVisible('#feng-job');
    const frames = [];
    const id = p.window.requestAnimationFrame((t) => frames.push(t));
    expect(id).toBeLessThan(0);
    const cancelled = p.window.requestAnimationFrame(() => frames.push('不该跑'));
    p.window.cancelAnimationFrame(cancelled);
    const idle = [];
    p.window.requestIdleCallback((deadline) => idle.push(deadline.didTimeout));
    await vi.advanceTimersByTimeAsync(20);
    expect(frames).toEqual([1000]);
    expect(idle).toEqual([false]);
    expect(p.native.raf).toHaveLength(0);

    p.document.reallyHidden = false;
    expect(p.window.requestAnimationFrame(() => undefined)).toBe(7);
    expect(p.window.requestIdleCallback(() => undefined)).toBe(9);
    expect(p.native.raf).toHaveLength(1);
    expect(p.native.idle).toHaveLength(1);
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
  runInNewContext(RELOAD_CODE, { chrome, Array, String });
  return calls;
}

describe('reload.js：换新代码页', () => {
  it('这个版本还没重载过：记下版本再重载；只剩这一页时先垫一个空白页，免得窗口关了 Chrome 退出', () => {
    const calls = loadReload({ version: '1.0.0.9', tabs: [{ id: 1 }] });
    expect(calls.stored).toEqual({ reloadedForVersion: '1.0.0.9' });
    expect(calls.created).toEqual([{ url: 'chrome://newtab/', active: false }]);
    expect(calls.reloads).toBe(1);
  });

  it('还有别的页：不垫空白页，直接重载', () => {
    const calls = loadReload({ version: '1.0.0.9', tabs: [{ id: 1 }, { id: 2 }] });
    expect(calls.created).toEqual([]);
    expect(calls.reloads).toBe(1);
  });

  it('这个版本已经重载过：不再重载（不会来回重载），本页换成新标签页', () => {
    const calls = loadReload({ version: '1.0.0.9', stored: { reloadedForVersion: '1.0.0.9' } });
    expect(calls.reloads).toBe(0);
    expect(calls.updated).toEqual([{ id: 1, info: { url: 'chrome://newtab/' } }]);
  });
});

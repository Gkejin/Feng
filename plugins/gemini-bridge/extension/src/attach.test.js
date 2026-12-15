/*
 * 风 · Gemini 助手 attach.js 单测：按段向后台要附件、拼回文件、三种交法、等传完、失败和超时。
 * 跑法：npx vitest run --config config/vitest.config.ts plugins/gemini-bridge/extension/src/attach.test.js
 * 页面和 chrome 接口都是假的：元素只按登记的选择器原样认，不解析 CSS；不起浏览器。
 * 真 Gemini 网页和谷歌搜索 AI 模式上认不认这些交法、卡片长什么样，留给本机验证。
 */
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CODE = readFileSync(new URL('./attach.js', import.meta.url), 'utf8');

/** 假元素：selectors 是它能被认出来的选择器原文。 */
function makeEl(selectors = [], text = '') {
  const el = {
    sel: new Set(selectors),
    children: [],
    parent: null,
    isConnected: true,
    textContent: text,
    attrs: {},
    events: [],
    onEvent: null,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(el.attrs, name) ? el.attrs[name] : null;
    },
    append(child) {
      child.parent = el;
      el.children.push(child);
      return child;
    },
    remove(child) {
      el.children = el.children.filter((c) => c !== child);
      child.isConnected = false;
    },
    contains(other) {
      for (let cur = other; cur; cur = cur.parent) if (cur === el) return true;
      return false;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.sel.has(sel)) out.push(child);
          walk(child);
        }
      };
      walk(el);
      return out;
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] ?? null;
    },
    dispatchEvent(event) {
      el.events.push(event);
      if (el.onEvent) el.onEvent(event);
      return true;
    },
    focus() {},
  };
  return el;
}

function load(chunks, opts = {}) {
  const body = makeEl();
  const editor = body.append(makeEl(['editor']));
  const requests = [];
  class FakeFile {
    constructor(parts, name, init) {
      this.name = name;
      this.type = init.type;
      this.bytes = Buffer.concat(parts.map((p) => Buffer.from(p)));
      this.size = this.bytes.length;
    }
  }
  class FakeDataTransfer {
    constructor() {
      this.files = [];
      this.items = { add: (file) => this.files.push(file) };
    }
  }
  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type;
      Object.assign(this, init);
    }
  }
  const context = {
    Date,
    Promise,
    Math,
    Uint8Array,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id),
    atob: (text) => Buffer.from(text, 'base64').toString('binary'),
    File: FakeFile,
    DataTransfer: FakeDataTransfer,
    Event: FakeEvent,
    ClipboardEvent: FakeEvent,
    DragEvent: FakeEvent,
    document: body,
    chrome: {
      runtime: {
        lastError: undefined,
        sendMessage(msg, cb) {
          requests.push(msg);
          if (opts.silent) return;
          const data = chunks[msg.file]?.[msg.seq];
          cb(data === undefined ? { ok: false } : { ok: true, data });
        },
      },
    },
  };
  runInNewContext(CODE, context);
  const traces = [];
  return {
    attach: context.FengAttach,
    body,
    editor,
    requests,
    traces,
    trace: (id, phase, detail) => traces.push([phase, detail]),
  };
}

/** 页面接住附件：每个文件冒一张卡片，卡片上先挂着转圈。 */
function acceptOn(env, type, opts = {}) {
  const shown = [];
  env.editor.onEvent = (event) => {
    if (event.type !== type) return;
    const files = event.clipboardData?.files ?? event.dataTransfer?.files ?? [];
    const count = opts.only ?? files.length;
    for (let i = 0; i < count; i += 1) {
      const chip = env.body.append(makeEl(['uploader-file-preview'], files[i].name));
      const spinner = chip.append(makeEl(['mat-progress-spinner']));
      shown.push({ chip, spinner, file: files[i] });
    }
  };
  return shown;
}

const HELLO = [['aGVs', 'bG8=']];
const LIST = [{ name: 'a.txt', mime: 'text/plain', size: 5, chunks: 2 }];

async function run(env, extra = {}) {
  return env.attach.upload({
    id: 'j-1',
    files: LIST,
    uploadTimeoutMs: 60_000,
    editor: env.editor,
    trace: env.trace,
    ...extra,
  });
}

describe('Gemini 助手 attach.js · 附件上传', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('按段要回附件拼成文件，粘贴交给页面，转圈消失才回成功', async () => {
    const env = load(HELLO);
    const shown = acceptOn(env, 'paste');
    let result = null;
    run(env).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(1000);
    expect(env.requests).toEqual([
      { type: 'ask-file-chunk', id: 'j-1', file: 0, seq: 0 },
      { type: 'ask-file-chunk', id: 'j-1', file: 0, seq: 1 },
    ]);
    expect(shown).toHaveLength(1);
    expect(shown[0].file.name).toBe('a.txt');
    expect(shown[0].file.type).toBe('text/plain');
    expect(shown[0].file.bytes.toString()).toBe('hello');
    // 还在传：不回。
    expect(result).toBeNull();

    shown[0].chip.remove(shown[0].spinner);
    await vi.advanceTimersByTimeAsync(500);
    expect(result).toEqual({ ok: true });
    expect(env.traces.map((t) => t[0])).toEqual(['附件取齐', '交附件', '附件传完']);
    expect(env.traces[1][1]).toBe('交法=粘贴 结果=all');
  });

  it('页面已有文件框：直接塞进去报 change，不点按钮', async () => {
    const env = load(HELLO);
    const input = env.body.append(makeEl(['input[type="file"]']));
    input.onEvent = (event) => {
      if (event.type === 'change') env.body.append(makeEl(['uploader-file-preview']));
    };
    let result = null;
    run(env).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(1000);
    expect(result).toEqual({ ok: true });
    expect(input.files).toHaveLength(1);
    expect(env.editor.events).toEqual([]);
  });

  it('粘贴不认、拖放认：换下一种交法', async () => {
    const env = load(HELLO);
    acceptOn(env, 'drop');
    let result = null;
    run(env).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(9000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(env.traces.find((t) => t[0] === '交附件' && t[1].includes('拖放'))).toBeTruthy();
    expect(result).toBeNull();
  });

  it('三种交法都没接住：判 attach-unsupported，不干等', async () => {
    const env = load(HELLO);
    let result = null;
    run(env).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(17_000);
    expect(result).toEqual({
      ok: false,
      reason: 'attach-unsupported：页面没接住附件（文件框、粘贴、拖放都试过），这件没在跑',
    });
  });

  it('页面提示上传失败：当场判失败，原因带上页面原话', async () => {
    const env = load(HELLO);
    acceptOn(env, 'paste');
    let result = null;
    run(env).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(1000);
    env.body.append(makeEl(['mat-snack-bar-container'], '文件上传失败，请重试'));
    await vi.advanceTimersByTimeAsync(500);
    expect(result).toEqual({
      ok: false,
      reason: 'attach-failed：页面提示附件上传失败（文件上传失败，请重试）',
    });
  });

  it('转圈一直不消失：到上传时限判 attach-timeout', async () => {
    const env = load(HELLO);
    acceptOn(env, 'paste');
    let result = null;
    run(env, { uploadTimeoutMs: 120_000 }).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(119_000);
    expect(result).toBeNull();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(result).toEqual({
      ok: false,
      reason: 'attach-timeout：附件 2 分钟没传完，这件没在跑',
    });
  });

  it('页面只接住一部分：判失败写明接住几个', async () => {
    const two = [
      { name: 'a.txt', mime: 'text/plain', size: 5, chunks: 2 },
      { name: 'b.txt', mime: 'text/plain', size: 5, chunks: 1 },
    ];
    const env = load([HELLO[0], ['aGVsbG8=']]);
    acceptOn(env, 'paste', { only: 1 });
    let result = null;
    run(env, { files: two }).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(9_000);
    expect(result).toEqual({
      ok: false,
      reason: 'attach-failed：页面只接住了 1/2 个附件，这件没在跑',
    });
  });

  it('后台给不出分段、或拼回来大小不对：判失败，不交给页面', async () => {
    const missing = load([['aGVs']]);
    let result = null;
    run(missing).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(100);
    expect(result).toEqual({
      ok: false,
      reason: 'attach-failed：没从扩展后台取到附件「a.txt」，这件没在跑',
    });
    expect(missing.editor.events).toEqual([]);

    const wrong = load([['aGVs', 'bG8gd29ybGQ=']]);
    result = null;
    run(wrong).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(100);
    expect(result.reason).toContain('拼回来大小对不上');
  });

  it('后台不回话：每段最多等 10 秒，判失败', async () => {
    const env = load(HELLO, { silent: true });
    let result = null;
    run(env).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(10_500);
    expect(result.reason).toContain('没从扩展后台取到附件');
  });

  it('页面换站了：当场停', async () => {
    const env = load(HELLO);
    let result = null;
    run(env, { alive: () => false }).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(100);
    expect(result).toEqual({ ok: false, reason: 'page-changed' });
  });

  it('不带附件：直接回成功，不向后台要东西', async () => {
    const env = load(HELLO);
    expect(await run(env, { files: [] })).toEqual({ ok: true });
    expect(env.requests).toEqual([]);
  });
});

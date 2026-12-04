/*
 * 风 · Gemini 助手 content.js 单测：深度研究入口走「+」→「更多工具」→「Deep Research」。
 * 跑法：npx vitest run plugins/gemini-bridge/extension/src/content.test.js
 * 假 DOM 只实现 content.js 用到的那一小套选择器和事件，不起浏览器、不连连接器；
 * 这里不碰真 DOM，用 vitest 默认的 node 环境就够，不用 jsdom。
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const CODE = readFileSync(new URL('./content.js', import.meta.url), 'utf8');

/* ---------- 极简假 DOM：只认 tag / .class / [attr] / [attr*=] / [attr^=]，够 content.js 用 ---------- */

function parsePart(part) {
  const tagM = /^[a-zA-Z][\w-]*/.exec(part);
  const classes = [...part.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  const attrs = [];
  for (const m of part.matchAll(/\[([^\]]+)\]/g)) {
    const am = /^([\w-]+)(?:\s*([\^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]i]+))\s*(i)?)?$/.exec(
      m[1],
    );
    if (am) {
      attrs.push({
        name: am[1],
        op: am[2] ?? '',
        value: am[3] ?? am[4] ?? am[5] ?? '',
        ci: !!am[6],
      });
    }
  }
  return { tag: tagM ? tagM[0].toUpperCase() : '', classes, attrs };
}

function matchesPart(el, p) {
  if (p.tag && el.tag !== p.tag) return false;
  for (const c of p.classes) if (!el.classes.has(c)) return false;
  for (const a of p.attrs) {
    const v = el.getAttribute(a.name);
    if (v == null) return false;
    let actual = v;
    let expected = a.value;
    if (a.ci) {
      actual = actual.toLowerCase();
      expected = expected.toLowerCase();
    }
    if (a.op === '=' && actual !== expected) return false;
    if (a.op === '*=' && !actual.includes(expected)) return false;
    if (a.op === '^=' && !actual.startsWith(expected)) return false;
    if (a.op === '$=' && !actual.endsWith(expected)) return false;
  }
  return true;
}

/** 按后代关系拆选择器，但忽略 [attr*="a b" i] 括号/引号里的空格。 */
function splitParts(s) {
  const out = [];
  let cur = '';
  let depth = 0;
  let quote = '';
  for (const ch of s) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '[') depth++;
    if (ch === ']') depth--;
    if (/\s/.test(ch) && depth === 0) {
      if (cur) out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function matchesAny(el, sel) {
  for (const simple of sel.split(',')) {
    const parts = splitParts(simple.trim());
    if (!parts.length) continue;
    if (!matchesPart(el, parsePart(parts[parts.length - 1]))) continue;
    let cur = el.parent;
    let ok = true;
    for (let i = parts.length - 2; i >= 0; i--) {
      let found = false;
      while (cur) {
        if (matchesPart(cur, parsePart(parts[i]))) {
          found = true;
          cur = cur.parent;
          break;
        }
        cur = cur.parent;
      }
      if (!found) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

class El {
  constructor(tag, opts = {}) {
    this.tag = tag.toUpperCase();
    this.classes = new Set((opts.cls ?? '').split(/\s+/).filter(Boolean));
    this.attrs = { ...(opts.attrs ?? {}) };
    this.text = opts.text ?? '';
    this.w = opts.w ?? 100;
    this.h = opts.h ?? 30;
    this.parent = null;
    this.children = [];
    this.isConnected = true;
    this.disabled = false;
    this.clicks = 0;
    this.onClick = null;
    this.listeners = {};
  }
  append(child) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  get parentElement() {
    return this.parent;
  }
  getAttribute(k) {
    return k in this.attrs ? this.attrs[k] : null;
  }
  get className() {
    return [...this.classes].join(' ');
  }
  get innerText() {
    return this.text;
  }
  get textContent() {
    return this.text;
  }
  set textContent(v) {
    this.text = String(v);
    this.children = [];
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: this.w, bottom: this.h, width: this.w, height: this.h };
  }
  focus() {
    return undefined;
  }
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  dispatchEvent(e) {
    (this.listeners[e.type] ?? []).forEach((f) => f(e));
    return true;
  }
  click() {
    this.clicks++;
    if (this.onClick) this.onClick();
  }
  closest(sel) {
    let node = this;
    while (node) {
      if (matchesAny(node, sel)) return node;
      node = node.parent;
    }
    return null;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (el) => {
      for (const c of el.children) {
        if (matchesAny(c, sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
}

/**
 * 把 content.js 装进假环境里跑一遍，返回页面骨架和投递出来的消息。
 * Date.now() 每次前进 30 秒、setTimeout 一律 0 毫秒：等菜单/等回答的循环几轮就走到头，测试不会挂住。
 */
function loadContent() {
  const posted = [];
  let listener;
  const root = new El('div', { w: 1280, h: 800 });
  const doc = {
    visibilityState: 'visible',
    body: root,
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    createRange: () => ({ selectNodeContents: () => undefined }),
    execCommand: () => true,
  };
  const win = {
    addEventListener: () => undefined,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    getSelection: () => ({ removeAllRanges: () => undefined, addRange: () => undefined }),
  };
  class Ev {
    constructor(type) {
      this.type = type;
    }
  }
  let fakeNow = Date.parse('2025-12-04T00:00:00Z');
  class FakeDate extends Date {
    static now() {
      fakeNow += 30_000;
      return fakeNow;
    }
  }
  const context = {
    chrome: {
      runtime: {
        onMessage: {
          addListener: (fn) => {
            listener = fn;
          },
        },
        sendMessage: (msg) => {
          posted.push(msg);
          return undefined;
        },
      },
    },
    window: win,
    document: doc,
    location: { hostname: 'gemini.google.com' },
    Date: FakeDate,
    Promise,
    Math,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    JSON,
    setTimeout: (fn) => globalThis.setTimeout(fn, 0),
    Event: Ev,
    MouseEvent: Ev,
    PointerEvent: Ev,
    KeyboardEvent: Ev,
    InputEvent: Ev,
  };
  runInNewContext(CODE, context);
  if (!listener) throw new Error('content.js 没注册 onMessage');

  const inputArea = root.append(new El('rich-textarea', { w: 720, h: 120 }));
  const editor = inputArea.append(
    new El('div', { cls: 'ql-editor', attrs: { contenteditable: 'true' }, w: 700, h: 60 }),
  );
  const send = root.append(new El('button', { cls: 'send-button', w: 40, h: 40 }));

  return {
    root,
    inputArea,
    editor,
    send,
    posted,
    fire: (job) => listener(job, undefined, () => undefined),
    addResponse(text) {
      const resp = root.append(new El('model-response', { w: 600, h: 200 }));
      resp.append(new El('div', { cls: 'markdown', text, w: 600, h: 200 }));
      return resp;
    },
  };
}

async function until(predicate, timeoutMs = 5000) {
  const stop = Date.now() + timeoutMs;
  while (Date.now() < stop) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return predicate();
}

/** 「+」菜单：真实页面上有上传文件、在 Google 上搜索、更多工具 › 这些项，容器比单项大得多。 */
function addPlusMenu(h, clicks, withMoreTools) {
  const plus = h.root.append(
    new El('button', { attrs: { 'aria-label': '上传文件' }, text: '+', w: 40, h: 40 }),
  );
  plus.onClick = () => {
    clicks.push('plus');
    const menu = h.root.append(new El('div', { attrs: { role: 'menu' }, w: 260, h: 380 }));
    menu.append(new El('div', { attrs: { role: 'menuitem' }, text: '上传文件' }));
    menu.append(new El('div', { attrs: { role: 'menuitem' }, text: '从云端硬盘添加' }));
    menu.append(new El('div', { attrs: { role: 'menuitem' }, text: '在 Google 上搜索' }));
    if (!withMoreTools) {
      menu.append(new El('div', { attrs: { role: 'menuitem' }, text: '更多上传选项' }));
      return;
    }
    const more = menu.append(
      new El('div', { attrs: { role: 'menuitem' }, text: '更多工具 ›', w: 240, h: 44 }),
    );
    more.onClick = () => {
      clicks.push('more-tools');
      const sub = menu.append(new El('div', { attrs: { role: 'menu' }, w: 240, h: 150 }));
      const deep = sub.append(
        new El('div', { attrs: { role: 'menuitem' }, text: 'Deep Research', w: 240, h: 44 }),
      );
      deep.onClick = () => {
        clicks.push('deep-research');
        h.inputArea.append(new El('span', { attrs: { role: 'chip' }, text: 'Deep Research' }));
      };
    };
  };
  return plus;
}

describe('Gemini 助手 content.js', () => {
  it('三步都在：按「+」→「更多工具」→「Deep Research」依次点，出现标签后照常发题', async () => {
    const h = loadContent();
    const clicks = [];
    addPlusMenu(h, clicks, true);
    h.send.onClick = () => h.addResponse('研究结果');

    h.fire({ type: 'ask', id: '1', prompt: '研究一下', deepResearch: true });
    await until(() => h.posted.some((m) => m.type === 'answer' || m.type === 'error'));

    expect(clicks).toEqual(['plus', 'more-tools', 'deep-research']);
    expect(h.posted.filter((m) => m.type === 'error')).toEqual([]);
    const answers = h.posted.filter((m) => m.type === 'answer');
    expect(answers.length).toBe(1);
    expect(answers[0].text).toBe('研究结果');
  });

  it('缺「更多工具」：错误原因写明卡在 more-tools，不再往下点 Deep Research', async () => {
    const h = loadContent();
    const clicks = [];
    addPlusMenu(h, clicks, false);

    h.fire({ type: 'ask', id: '2', prompt: '研究一下', deepResearch: true });
    await until(() => h.posted.some((m) => m.type === 'error'));

    const errors = h.posted.filter((m) => m.type === 'error');
    expect(errors.length).toBe(1);
    expect(errors[0].reason).toMatch(/^page-changed/);
    expect(errors[0].reason).toMatch(/more-tools/);
    expect(clicks).toEqual(['plus']);
  });

  it('连「+」都找不到：错误原因写明卡在 plus', async () => {
    const h = loadContent();

    h.fire({ type: 'ask', id: '3', prompt: '研究一下', deepResearch: true });
    await until(() => h.posted.some((m) => m.type === 'error'));

    const errors = h.posted.filter((m) => m.type === 'error');
    expect(errors.length).toBe(1);
    expect(errors[0].reason).toMatch(/^page-changed/);
    expect(errors[0].reason).toMatch(/plus/);
  });

  it('输入框里已有「Deep Research」标签就算已开，不点菜单直接发题', async () => {
    const h = loadContent();
    const clicks = [];
    addPlusMenu(h, clicks, true);
    h.inputArea.append(new El('span', { attrs: { role: 'chip' }, text: 'Deep Research' }));
    h.send.onClick = () => h.addResponse('研究结果');

    h.fire({ type: 'ask', id: '4', prompt: '研究一下', deepResearch: true });
    await until(() => h.posted.some((m) => m.type === 'answer' || m.type === 'error'));

    expect(clicks).toEqual([]);
    expect(h.posted.filter((m) => m.type === 'error')).toEqual([]);
    expect(h.posted.filter((m) => m.type === 'answer').length).toBe(1);
  });

  it('普通提问：一个回复里多个正文块（多节长文）都取回，不只取第一句', async () => {
    const h = loadContent();
    h.send.onClick = () => {
      const resp = h.root.append(new El('model-response', { w: 600, h: 200 }));
      resp.append(
        new El('div', { cls: 'markdown', text: '当前回合系统未分配联网检索额度，', w: 600, h: 40 }),
      );
      resp.append(new El('div', { cls: 'markdown', text: '第二节：正文继续。', w: 600, h: 40 }));
      resp.append(new El('div', { cls: 'markdown', text: '第三节：更多内容。', w: 600, h: 40 }));
    };

    h.fire({ type: 'ask', id: '5', prompt: '普通提问', deepResearch: false });
    await until(() => h.posted.some((m) => m.type === 'answer' || m.type === 'error'));

    const answers = h.posted.filter((m) => m.type === 'answer');
    expect(answers.length).toBe(1);
    expect(answers[0].text).toMatch(/当前回合系统未分配联网检索额度/);
    expect(answers[0].text).toMatch(/第二节：正文继续/);
    expect(answers[0].text).toMatch(/第三节：更多内容/);
  });
});

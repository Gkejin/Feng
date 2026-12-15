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
function loadContent(opts = {}) {
  const posted = [];
  let listener;
  const root = new El('div', { w: 1280, h: 800 });
  // typeText：execCommand('insertText') 真把字写进输入框（默认不写，老用例照旧）。
  const holder = { editor: null };
  const doc = {
    // visibility：后台题目页的标签页是隐藏的（hidden），页面脚本被节流、回得慢。
    visibilityState: opts.visibility ?? 'visible',
    body: root,
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => {
      // throwOnScript：收尾时页面读不出来（报错信息里带着地址上的 f.sid），看流水会不会漏它。
      if (opts.throwOnScript && sel === 'script') {
        const err = new Error(
          '页面读取失败（https://gemini.google.com/app/leak111aaa?f.sid=-4242）',
        );
        err.name = 'TypeError';
        throw err;
      }
      return root.querySelectorAll(sel);
    },
    createRange: () => ({ selectNodeContents: () => undefined }),
    execCommand: (cmd, ui, value) => {
      if (opts.typeText && cmd === 'insertText' && holder.editor && typeof value === 'string') {
        holder.editor.textContent = value;
      }
      return true;
    },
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
  // 默认每次 now() 前进 30 秒，让老用例几轮就走完；新用例传 autoStepMs:0 自己 advance。
  const autoStep = opts.autoStepMs ?? 30_000;
  class FakeDate extends Date {
    static now() {
      fakeNow += autoStep;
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
    location: {
      hostname: 'gemini.google.com',
      origin: 'https://gemini.google.com',
      pathname: opts.pathname ?? '/app',
    },
    // 删会话要用：页面里直接发 batchexecute 请求。
    fetch: opts.fetch,
    URLSearchParams,
    AbortController,
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
    performance: { now: () => 0 },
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
  // attach：替 attach.js 挂上的附件模块（manifest 里它先于 content.js 装进页面）。
  if (opts.attach !== undefined) context.FengAttach = opts.attach;
  runInNewContext(CODE, context);
  if (!listener) throw new Error('content.js 没注册 onMessage');

  const inputArea = root.append(new El('rich-textarea', { w: 720, h: 120 }));
  const editor = inputArea.append(
    new El('div', { cls: 'ql-editor', attrs: { contenteditable: 'true' }, w: 700, h: 60 }),
  );
  holder.editor = editor;
  const send = root.append(new El('button', { cls: 'send-button', w: 40, h: 40 }));

  return {
    root,
    inputArea,
    editor,
    send,
    posted,
    // 地址：用例可以中途改 pathname，模拟后台题目页被导航到别的会话。
    location: context.location,
    fire: (job) => listener(job, undefined, () => undefined),
    advance: (ms) => {
      fakeNow += ms;
    },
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

  it('分段流式输出：中间停顿超过旧 3 秒窗口、停止按钮还在时不判完成', async () => {
    // 时钟不自动前进，由测试精准摆出「首句后停 10 秒（远超旧 3 秒窗口）」这种中间停顿。
    const h = loadContent({ autoStepMs: 0 });
    let body = null;
    let resp = null;
    let stop = null;
    h.send.onClick = () => {
      h.root.append(new El('user-query', { text: '剖析 6 个产品', w: 600, h: 40 }));
      resp = h.addResponse('第一节：产品剖析 1');
      body = resp.querySelector('.markdown');
      // 生成中：停止按钮可见，说明还在写。
      stop = h.root.append(new El('button', { attrs: { 'aria-label': 'Stop generating' } }));
    };

    h.fire({ type: 'ask', id: 'stream-1', prompt: '剖析 6 个产品', deepResearch: false });
    await until(() => body !== null);
    h.advance(10_000); // 停顿 10 秒，远超旧的 3 秒稳定窗口
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.posted.filter((m) => m.type === 'answer')).toEqual([]);

    // 第二段流式追加，停止按钮仍在。
    body.textContent = body.textContent + '\n第二节：产品剖析 2';
    h.advance(10_000);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.posted.filter((m) => m.type === 'answer')).toEqual([]);

    // 完成标记出现、停止按钮还在：仍算在生成，不许判完成。
    resp.append(new El('button', { attrs: { 'aria-label': 'Regenerate response' } }));
    h.advance(5_000);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.posted.filter((m) => m.type === 'answer')).toEqual([]);

    // 停止按钮消失后由完成标记收尾：两节全文都要取回。
    stop.isConnected = false;
    await until(() => h.posted.some((m) => m.type === 'answer'));
    const answers = h.posted.filter((m) => m.type === 'answer');
    expect(answers.length).toBe(1);
    expect(answers[0].text).toMatch(/第一节：产品剖析 1/);
    expect(answers[0].text).toMatch(/第二节：产品剖析 2/);
  });

  it('一次都没见到停止按钮：文字静止 10 秒不判完成，满 30 秒兜底才取回', async () => {
    const h = loadContent({ autoStepMs: 0 });
    h.send.onClick = () => undefined;

    h.fire({ type: 'ask', id: 'fallback-1', prompt: '写个长回答', deepResearch: false });
    // 提问气泡和回答容器在发题之后才冒出来；这一例页面上始终没有停止按钮。
    await new Promise((resolve) => setTimeout(resolve, 300));
    h.root.append(new El('user-query', { text: '写个长回答', w: 600, h: 40 }));
    h.addResponse('第一节：这一段写完 Gemini 会停一会儿再写下一节。');

    await until(() => h.posted.some((m) => m.type === 'progress' && /等回答写完/.test(m.step)));
    h.advance(10_000);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.posted.filter((m) => m.type === 'answer')).toEqual([]);

    h.advance(21_000); // 累计静止 31 秒，超过 30 秒兜底窗口
    await until(() => h.posted.some((m) => m.type === 'answer'));
    const answers = h.posted.filter((m) => m.type === 'answer');
    expect(answers.length).toBe(1);
    expect(answers[0].text).toMatch(/第一节/);
  });

  it('见过停止按钮：它消失、文字静止 3 秒就取回，不用干等 30 秒兜底', async () => {
    const h = loadContent({ autoStepMs: 0 });
    let stop = null;
    h.send.onClick = () => {
      h.root.append(new El('user-query', { text: '写个短回答', w: 600, h: 40 }));
      h.addResponse('短回答正文');
      stop = h.root.append(new El('button', { attrs: { 'aria-label': 'Stop generating' } }));
    };

    h.fire({ type: 'ask', id: 'stop-1', prompt: '写个短回答', deepResearch: false });
    await until(() => h.posted.some((m) => m.type === 'progress' && /等回答写完/.test(m.step)));
    h.advance(10_000); // 停止按钮还在：不判完成
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.posted.filter((m) => m.type === 'answer')).toEqual([]);

    stop.isConnected = false;
    h.advance(5_000);
    await until(() => h.posted.some((m) => m.type === 'answer'));
    const answers = h.posted.filter((m) => m.type === 'answer');
    expect(answers.length).toBe(1);
    expect(answers[0].text).toBe('短回答正文');
  });

  it('上一轮回答的完成标记不算这一轮写完：新回答出来前不交回旧答案', async () => {
    const h = loadContent({ autoStepMs: 0 });
    let round = 0;
    let stop = null;
    h.send.onClick = () => {
      round += 1;
      h.root.append(new El('user-query', { text: '第 ' + round + ' 个问题', w: 600, h: 40 }));
      stop = h.root.append(new El('button', { attrs: { 'aria-label': 'Stop generating' } }));
      if (round === 1) {
        const first = h.addResponse('第一轮回答');
        first.append(new El('button', { attrs: { 'aria-label': 'Regenerate response' } }));
      }
      // 第二轮：页面先只有停止按钮，新的回答容器还没出来，上一轮那个还带着完成标记。
    };

    h.fire({ type: 'ask', id: 'stale-1', prompt: '第一个问题', deepResearch: false });
    await until(() => h.posted.some((m) => m.type === 'progress' && /等回答写完/.test(m.step)));
    stop.isConnected = false;
    h.advance(5_000);
    await until(() => h.posted.some((m) => m.type === 'answer'));
    expect(h.posted.filter((m) => m.type === 'answer').length).toBe(1);

    h.fire({ type: 'ask', id: 'stale-2', prompt: '第二个问题', deepResearch: false });
    h.advance(10_000);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.posted.filter((m) => m.type === 'answer').length).toBe(1);

    // 新回答容器出现、停止按钮还在：还在写，不交回。
    const second = h.addResponse('第二轮回答，比第一轮长一些');
    h.advance(10_000);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.posted.filter((m) => m.type === 'answer').length).toBe(1);

    stop.isConnected = false;
    h.advance(5_000);
    await until(() => h.posted.filter((m) => m.type === 'answer').length === 2);
    const answers = h.posted.filter((m) => m.type === 'answer');
    expect(answers.length).toBe(2);
    expect(answers[1].text).toBe(second.querySelector('.markdown').textContent);
    expect(answers[1].text).toBe('第二轮回答，比第一轮长一些');
  });

  it('普通提问：一个回复里多个正文块（多节长文）都取回，不只取第一句', async () => {
    // 每读一次时钟走 5 秒：默认 30 秒一步时，等待循环里多读几次时钟就把 5 分钟总时限耗光了。
    const h = loadContent({ autoStepMs: 5_000 });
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

/** 造一题很快答完的普通提问：点发送就冒出提问气泡、回答和停止按钮，停止按钮随后消失。 */
async function answerQuickly(h, id, deleteChat) {
  let stop = null;
  h.send.onClick = () => {
    h.root.append(new El('user-query', { text: '问一句', w: 600, h: 40 }));
    h.addResponse('答一句');
    stop = h.root.append(new El('button', { attrs: { 'aria-label': 'Stop generating' } }));
  };
  h.fire({ type: 'ask', id, prompt: '问一句', deepResearch: false, deleteChat });
  await until(() => h.posted.some((m) => m.type === 'progress' && /等回答写完/.test(m.step)));
  stop.isConnected = false;
  h.advance(4_000);
  await until(() => h.posted.some((m) => m.type === 'answer'));
}

/** 页面源码里那三个值：删会话的请求要带上。 */
function addPageValues(h) {
  h.root.append(
    new El('script', {
      text: 'window.WIZ_global_data = {"SNlM0e":"口令-123","cfb2h":"boq_build","FdrFJe":"-4242"};',
    }),
  );
}

function fakeFetch(replyText, status = 200) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    return { ok: status >= 200 && status < 300, status, text: async () => replyText };
  };
  return { calls, fn };
}

/** 删除请求先挂着，由用例决定什么时候回：用来看清「收尾还没做完」这一段。 */
function deferredFetch(replyText) {
  const calls = [];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    await gate;
    return { ok: true, status: 200, text: async () => replyText };
  };
  return { calls, fn, release: () => release() };
}

const DELETED = ")]}'\n\n120\n" + '[["wrb.fr","GzXR5e","[]",null,null,null,"generic"],["di",42]]';
const REFUSED = ")]}'\n\n120\n" + '[["wrb.fr","GzXR5e",null,null,null,[3],"generic"],["di",42]]';

describe('Gemini 助手 content.js：用完删会话（直接发请求，不点界面）', () => {
  it('回答交回后发删除请求：本站 batchexecute、RPC GzXR5e、会话号带 c_、带页面里的三个值；令牌不进流水', async () => {
    const net = fakeFetch(DELETED);
    const h = loadContent({ autoStepMs: 0, pathname: '/app/abc123def', fetch: net.fn });
    addPageValues(h);
    await answerQuickly(h, 'del-1', true);
    await until(() => h.posted.some((m) => m.type === 'cleanup-done'));

    expect(h.posted.find((m) => m.type === 'cleanup-done')).toEqual({
      type: 'cleanup-done',
      id: 'del-1',
      ok: true,
      step: 'done',
    });
    const first = new URL(net.calls[0].url);
    expect(first.origin + first.pathname).toBe(
      'https://gemini.google.com/_/BardChatUi/data/batchexecute',
    );
    expect(first.searchParams.get('rpcids')).toBe('GzXR5e');
    expect(first.searchParams.get('bl')).toBe('boq_build');
    expect(first.searchParams.get('f.sid')).toBe('-4242');
    expect(first.searchParams.get('source-path')).toBe('/app/abc123def');
    expect(first.searchParams.get('rt')).toBe('c');
    expect(net.calls[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin' });
    expect(net.calls[0].init.headers['X-Same-Domain']).toBe('1');
    const body = new URLSearchParams(net.calls[0].init.body);
    expect(body.get('at')).toBe('口令-123');
    expect(JSON.parse(body.get('f.req'))).toEqual([
      [['GzXR5e', JSON.stringify(['c_abc123def']), null, 'generic']],
    ]);
    // 网页删完紧跟着的那一条也照发。
    expect(new URL(net.calls[1].url).searchParams.get('rpcids')).toBe('qWymEb');
    // 发出去的只是删除请求：流水写「已提交删除」，不写「已删除」。
    expect(
      h.posted.some((m) => m.type === 'trace' && m.phase === '删会话' && m.detail === '已提交删除'),
    ).toBe(true);
    // 删除要用的令牌只在页面里用，流水里一个字都不出现。
    expect(JSON.stringify(h.posted)).not.toContain('口令-123');
  });

  it('多账号地址（/u/1/app/…）：请求也发到这个账号自己的路径下', async () => {
    const net = fakeFetch(DELETED);
    const h = loadContent({ autoStepMs: 0, pathname: '/u/1/app/xyz789abc', fetch: net.fn });
    addPageValues(h);
    await answerQuickly(h, 'del-2', true);
    await until(() => h.posted.some((m) => m.type === 'cleanup-done'));
    expect(net.calls[0].url).toMatch(
      /^https:\/\/gemini\.google\.com\/u\/1\/_\/BardChatUi\/data\/batchexecute\?/,
    );
    expect(JSON.parse(new URLSearchParams(net.calls[0].init.body).get('f.req'))[0][0][1]).toBe(
      JSON.stringify(['c_xyz789abc']),
    );
  });

  it('接口说删不了、回错误码、页面里没令牌：都报没删成并写明停在哪', async () => {
    const refused = fakeFetch(REFUSED);
    const a = loadContent({ autoStepMs: 0, pathname: '/app/aaa111bbb', fetch: refused.fn });
    addPageValues(a);
    await answerQuickly(a, 'r-1', true);
    await until(() => a.posted.some((m) => m.type === 'cleanup-done'));
    expect(a.posted.find((m) => m.type === 'cleanup-done')).toMatchObject({
      ok: false,
      step: 'rejected',
    });

    const httpError = fakeFetch('', 400);
    const b = loadContent({ autoStepMs: 0, pathname: '/app/ccc222ddd', fetch: httpError.fn });
    addPageValues(b);
    await answerQuickly(b, 'r-2', true);
    await until(() => b.posted.some((m) => m.type === 'cleanup-done'));
    expect(b.posted.find((m) => m.type === 'cleanup-done')).toMatchObject({
      ok: false,
      step: 'http-400',
    });

    const noToken = fakeFetch(DELETED);
    const c = loadContent({ autoStepMs: 0, pathname: '/app/eee333fff', fetch: noToken.fn });
    await answerQuickly(c, 'r-3', true);
    await until(() => c.posted.some((m) => m.type === 'cleanup-done'));
    expect(c.posted.find((m) => m.type === 'cleanup-done')).toMatchObject({
      ok: false,
      step: 'no-token',
    });
    expect(noToken.calls).toEqual([]);
  });

  it('设置成留着（deleteChat 不为真）：不发删除请求，也不报收尾', async () => {
    const net = fakeFetch(DELETED);
    const h = loadContent({ autoStepMs: 0, pathname: '/app/keep123keep', fetch: net.fn });
    addPageValues(h);
    await answerQuickly(h, 'keep-1', false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(net.calls).toEqual([]);
    expect(h.posted.some((m) => m.type === 'cleanup-done')).toBe(false);
  });

  it('题发出去了但地址一直没换成会话页（拿不到会话号）：报 no-cid，不发删除请求', async () => {
    const net = fakeFetch(DELETED);
    const h = loadContent({ autoStepMs: 0, fetch: net.fn });
    addPageValues(h);
    await answerQuickly(h, 'none-1', true);
    await until(() => h.posted.some((m) => m.type === 'cleanup-done'));
    expect(h.posted.find((m) => m.type === 'cleanup-done')).toMatchObject({
      ok: false,
      step: 'no-cid',
    });
    const trace = h.posted.filter((m) => m.type === 'trace' && m.phase === '删会话');
    expect(trace.some((m) => /没记下这道题的会话号/.test(m.detail))).toBe(true);
    expect(net.calls).toEqual([]);
  });

  it('题跑着时后台页被导航到用户自己的会话：收尾不删，写明会话已不是这道题的', async () => {
    const net = fakeFetch(DELETED);
    const h = loadContent({ autoStepMs: 0, pathname: '/app/ours111aaa', fetch: net.fn });
    addPageValues(h);
    let stop = null;
    h.send.onClick = () => {
      h.root.append(new El('user-query', { text: '问一句', w: 600, h: 40 }));
      h.addResponse('答一句');
      stop = h.root.append(new El('button', { attrs: { 'aria-label': 'Stop generating' } }));
    };
    h.fire({ type: 'ask', id: 'nav-1', prompt: '问一句', deepResearch: false, deleteChat: true });
    await until(() => h.posted.some((m) => m.type === 'progress' && /等回答写完/.test(m.step)));
    // 用户在自己的标签页里点开了别的对话，这道题的页面也被带到了那个会话上。
    h.location.pathname = '/app/users222bbb';
    stop.isConnected = false;
    h.advance(4_000);
    await until(() => h.posted.some((m) => m.type === 'cleanup-done'));

    expect(h.posted.find((m) => m.type === 'cleanup-done')).toMatchObject({
      ok: false,
      step: 'other-conversation',
    });
    const trace = h.posted.filter((m) => m.type === 'trace' && m.phase === '删会话');
    expect(trace.some((m) => /会话已不是这道题的/.test(m.detail))).toBe(true);
    // 用户的会话一个请求都没碰。
    expect(net.calls).toEqual([]);
  });

  it('同一件被回执兜底重投：收尾没做完、收尾做完都不重跑不重删', async () => {
    const net = deferredFetch(DELETED);
    const h = loadContent({ autoStepMs: 0, pathname: '/app/dup111aaa', fetch: net.fn });
    addPageValues(h);
    let sends = 0;
    let stop = null;
    h.send.onClick = () => {
      sends += 1;
      h.root.append(new El('user-query', { text: '问一句', w: 600, h: 40 }));
      h.addResponse('答一句');
      stop = h.root.append(new El('button', { attrs: { 'aria-label': 'Stop generating' } }));
    };
    const ask = {
      type: 'ask',
      id: 'dup-1',
      prompt: '问一句',
      deepResearch: false,
      deleteChat: true,
    };
    h.fire(ask);
    await until(() => h.posted.some((m) => m.type === 'progress' && /等回答写完/.test(m.step)));
    stop.isConnected = false;
    h.advance(4_000);
    // 回答已经交回、删除请求还挂着：3 秒回执兜底这时把同一件重投一次。
    await until(() => h.posted.some((m) => m.type === 'answer'));
    h.fire(ask);
    net.release();
    await until(() => h.posted.some((m) => m.type === 'cleanup-done'));
    // 收尾完、标签页还没关，又投一次：记着这一件已经收尾，同样不重跑。
    h.fire(ask);
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(sends).toBe(1);
    expect(h.posted.filter((m) => m.type === 'answer')).toHaveLength(1);
    expect(h.posted.filter((m) => m.type === 'cleanup-done')).toHaveLength(1);
    // 删除只发了一次（加紧跟的那条后台任务刷新），同一个会话没删两次。
    expect(
      net.calls.filter((c) => new URL(c.url).searchParams.get('rpcids') === 'GzXR5e'),
    ).toHaveLength(1);
    expect(net.calls).toHaveLength(2);
  });

  it('回话里内层带 er 段：不算删成，报 rejected，也不再发跟着的那条', async () => {
    const INNER_ER =
      ")]}'\n\n120\n" +
      '[["wrb.fr","GzXR5e","[[\\"er\\",null,null,null,null,null,3]]",null,null,null,"generic"],["di",42]]';
    const net = fakeFetch(INNER_ER);
    const h = loadContent({ autoStepMs: 0, pathname: '/app/err111aaa', fetch: net.fn });
    addPageValues(h);
    await answerQuickly(h, 'er-1', true);
    await until(() => h.posted.some((m) => m.type === 'cleanup-done'));
    expect(h.posted.find((m) => m.type === 'cleanup-done')).toMatchObject({
      ok: false,
      step: 'rejected',
    });
    expect(net.calls).toHaveLength(1);
  });

  it('收尾时页面出错：流水只记错误名，不出现 f.sid 这类账号会话标识', async () => {
    const net = fakeFetch(DELETED);
    const h = loadContent({
      autoStepMs: 0,
      pathname: '/app/leak111aaa',
      fetch: net.fn,
      throwOnScript: true,
    });
    addPageValues(h);
    await answerQuickly(h, 'leak-1', true);
    await until(() => h.posted.some((m) => m.type === 'cleanup-done'));
    expect(h.posted.find((m) => m.type === 'cleanup-done')).toMatchObject({
      ok: false,
      step: 'error',
    });
    const trace = h.posted.filter((m) => m.type === 'trace' && m.phase === '删会话');
    expect(trace.some((m) => m.detail === '出错：TypeError')).toBe(true);
    expect(JSON.stringify(h.posted)).not.toContain('f.sid');
    expect(net.calls).toEqual([]);
  });
});

describe('Gemini 助手 content.js：后台页里发送不生效时重发', () => {
  it('点了发送题还留在输入框：几秒后改用回车再发一次，发出去就不再重发', async () => {
    const h = loadContent({ autoStepMs: 0, typeText: true });
    let sendClicks = 0;
    let enters = 0;
    h.send.onClick = () => {
      sendClicks += 1; // 第一下不生效：题还在输入框里
    };
    h.editor.addEventListener('keydown', () => {
      enters += 1;
      h.editor.textContent = '';
      h.root.append(new El('user-query', { text: '问一句', w: 600, h: 40 }));
      h.addResponse('答一句');
    });
    h.fire({ type: 'ask', id: 'resend-1', prompt: '问一句', deepResearch: false });
    await until(() => h.posted.some((m) => m.type === 'progress' && /点发送/.test(m.step)));
    expect(sendClicks).toBe(1);
    h.advance(4_100);
    await until(() => h.posted.some((m) => m.type === 'trace' && m.phase === '重发'));
    const resend = h.posted.find((m) => m.type === 'trace' && m.phase === '重发');
    expect(resend.detail).toMatch(/^第 2 次（回车） 输入框还剩=3 /);
    expect(enters).toBe(1);
    h.advance(4_100);
    await until(() => h.posted.some((m) => m.type === 'progress' && /等回答写完/.test(m.step)));
    // 回车那一下发出去了：不再点第三次。
    expect(h.posted.filter((m) => m.type === 'trace' && m.phase === '重发')).toHaveLength(1);
    expect(sendClicks).toBe(1);
  });

  it('页面提示只记类别、长度和命中的关键词；对话框里的账号名、会话标题一个字都不进流水', async () => {
    const h = loadContent({ autoStepMs: 0, typeText: true });
    h.send.onClick = () => undefined;
    // 提示条用不算报错的说法：「出了点问题」这类报错现在一出现就当场判失败，走不到重发。
    h.root.append(new El('div', { attrs: { role: 'alert' }, text: '上传未完成，请重试' }));
    // 弹窗里放的是账号显示名、会话标题、回答片段这类正文：dialog、alertdialog 整类都不读。
    h.root.append(
      new El('div', { attrs: { role: 'dialog' }, text: 'Google 账号：某人 (someone@example.com)' }),
    );
    h.root.append(
      new El('div', { attrs: { role: 'alertdialog' }, text: '会话标题：某人的项目方案' }),
    );
    h.fire({ type: 'ask', id: 'notice-1', prompt: '问一句', deepResearch: false });
    await until(() => h.posted.some((m) => m.type === 'progress' && /点发送/.test(m.step)));
    h.advance(4_100);
    await until(() => h.posted.some((m) => m.type === 'trace' && m.phase === '重发'));
    const detail = h.posted.find((m) => m.type === 'trace' && m.phase === '重发').detail;
    expect(detail).toContain('页面提示=alert 长度=9 关键词=重试');
    expect(detail).not.toContain('上传未完成');
    expect(detail).not.toContain('example.com');
    expect(detail).not.toContain('某人');
    expect(detail).not.toContain('会话标题');
    expect(JSON.stringify(h.posted)).not.toContain('someone@example.com');
  });

  it('点发送就把提问气泡插进页面：这轮题已算发出去，输入框清得慢也不再发', async () => {
    const h = loadContent({ autoStepMs: 0, typeText: true });
    let sendClicks = 0;
    h.send.onClick = () => {
      sendClicks += 1;
      // 点下去这一轮的提问气泡就插进来了，输入框却还留着题（页面清得慢）。
      h.root.append(new El('user-query', { text: '问一句', w: 600, h: 40 }));
    };
    h.fire({ type: 'ask', id: 'bubble-1', prompt: '问一句', deepResearch: false });
    await until(() => h.posted.some((m) => m.type === 'progress' && /点发送/.test(m.step)));
    h.advance(4_100);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(sendClicks).toBe(1);
    expect(h.posted.filter((m) => m.type === 'trace' && m.phase === '重发')).toEqual([]);
  });

  it('最后一条提问气泡已经含着这道题：不再重发', async () => {
    const h = loadContent({ autoStepMs: 0, typeText: true });
    let sendClicks = 0;
    // 页面里早就挂着这道题的提问气泡（同一件被重投、页面还没清掉）：基线里已经有它。
    h.root.append(new El('user-query', { text: '问一句', w: 600, h: 40 }));
    h.send.onClick = () => {
      sendClicks += 1; // 第一下没生效：题还在输入框里
    };
    h.fire({ type: 'ask', id: 'bubble-2', prompt: '问一句', deepResearch: false });
    await until(() => h.posted.some((m) => m.type === 'progress' && /点发送/.test(m.step)));
    h.advance(4_100);
    await until(() => h.posted.some((m) => m.type === 'trace' && m.phase === '重发'));
    const resend = h.posted.find((m) => m.type === 'trace' && m.phase === '重发');
    expect(resend.detail).toContain('最后一条提问气泡已含这道题');
    expect(sendClicks).toBe(1);
  });

  it('重发前输入框换成了别的框（修改方案框）：不发到那个框里，只记流水', async () => {
    const h = loadContent({ autoStepMs: 0, typeText: true });
    let sendClicks = 0;
    let typedInOther = 0;
    h.send.onClick = () => {
      sendClicks += 1; // 第一下没生效
      // 点完发送，页面把原输入框换掉了，换成深度研究的「修改方案」框。
      h.editor.isConnected = false;
      const other = h.root.append(
        new El('div', {
          cls: 'ql-editor',
          attrs: { contenteditable: 'true' },
          text: '把第二节改短一点',
          w: 700,
          h: 60,
        }),
      );
      other.addEventListener('keydown', () => {
        typedInOther += 1;
      });
      other.onClick = () => {
        typedInOther += 1;
      };
    };
    h.fire({ type: 'ask', id: 'editor-1', prompt: '问一句', deepResearch: false });
    await until(() => h.posted.some((m) => m.type === 'progress' && /点发送/.test(m.step)));
    h.advance(4_100);
    await until(() => h.posted.some((m) => m.type === 'trace' && m.phase === '重发'));
    const resend = h.posted.find((m) => m.type === 'trace' && m.phase === '重发');
    expect(resend.detail).toContain('输入框已换成别的框');
    expect(typedInOther).toBe(0);
    expect(sendClicks).toBe(1);
  });

  it('回车只派 keydown 一个事件：页面两处都挂了发送，派三种会发两遍', async () => {
    const h = loadContent({ autoStepMs: 0, typeText: true });
    h.send.disabled = true; // 发送键灰着：走回车那条路
    const events = [];
    for (const type of ['keydown', 'keypress', 'keyup']) {
      h.editor.addEventListener(type, () => {
        events.push(type);
        if (type === 'keydown') {
          h.editor.textContent = '';
          h.root.append(new El('user-query', { text: '问一句', w: 600, h: 40 }));
          h.addResponse('答一句');
        }
      });
    }
    h.fire({ type: 'ask', id: 'enter-1', prompt: '问一句', deepResearch: false });
    await until(() => events.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(events).toEqual(['keydown']);
  });

  it('页面在后台（隐藏）时等 8 到 10 秒才重发，而且只重发一次', async () => {
    const h = loadContent({ autoStepMs: 0, typeText: true, visibility: 'hidden' });
    let sendClicks = 0;
    h.send.onClick = () => {
      sendClicks += 1; // 一直不生效：题留在输入框里
    };
    h.fire({ type: 'ask', id: 'hidden-1', prompt: '问一句', deepResearch: false });
    await until(() => h.posted.some((m) => m.type === 'progress' && /点发送/.test(m.step)));

    // 4 秒：可见页这时该重发了，后台页还在等。
    h.advance(4_100);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(h.posted.filter((m) => m.type === 'trace' && m.phase === '重发')).toEqual([]);

    // 累计 9.1 秒：等够了，重发一次。
    h.advance(5_000);
    await until(() => h.posted.some((m) => m.type === 'trace' && m.phase === '重发'));
    const traces = h.posted.filter((m) => m.type === 'trace' && m.phase === '重发');
    expect(traces).toHaveLength(1);
    expect(traces[0].detail).toMatch(/^第 2 次/);
    expect(sendClicks).toBe(1);

    // 再等很久也不会有第三次：重发次数只有 2。
    h.advance(30_000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(h.posted.filter((m) => m.type === 'trace' && m.phase === '重发')).toHaveLength(1);
  });
});

/** 等到这一件报出「等回答写完」：之后的等待循环才会查报错、查页面动没动。 */
async function untilWaiting(h) {
  await until(() => h.posted.some((m) => m.type === 'progress' && /等回答写完/.test(m.step)));
}

/** 深度研究的现场：输入框里已有标签，点发送后停止键出现、回答块是空的（还没出方案就在跑）。 */
function deepScene(h) {
  h.inputArea.append(new El('span', { attrs: { role: 'chip' }, text: 'Deep Research' }));
  const scene = { stop: null, resp: null };
  h.send.onClick = () => {
    scene.stop = h.root.append(new El('button', { attrs: { 'aria-label': 'Stop generating' } }));
    scene.resp = h.root.append(new El('model-response', { w: 600, h: 200 }));
  };
  return scene;
}

/** 深度研究过了方案那一段（停止键在、等方案卡片宽限 5 秒），走到等回答写完。 */
async function deepToWaiting(h, id) {
  h.fire({ type: 'ask', id, prompt: '研究一下', deepResearch: true });
  await until(() => h.posted.some((m) => m.type === 'progress' && /拟定方案/.test(m.step)));
  h.advance(6_000);
  await untilWaiting(h);
}

function errorsOf(h) {
  return h.posted.filter((m) => m.type === 'error');
}

describe('Gemini 助手 content.js：网页报错和页面不动了要当场判失败', () => {
  it('深度研究等待中页面出现「我们的服务器已达负载上限。请稍后再试。」：判失败，原因写明服务器负载上限', async () => {
    // 2026-12-14 真机：停止键消失、回答块没了，页面只剩这句报错，连接器却一直报「等回答写完」。
    const h = loadContent({ autoStepMs: 0 });
    const scene = deepScene(h);
    await deepToWaiting(h, 'busy-1');
    expect(errorsOf(h)).toEqual([]);

    scene.stop.isConnected = false;
    scene.resp.isConnected = false;
    // 报错放在自定义标签里：老代码只看 div/span/p/li，正是这样漏过去的。
    h.root.append(new El('error-banner', { text: '我们的服务器已达负载上限。请稍后再试。' }));
    h.advance(1_100);
    await until(() => errorsOf(h).length > 0);

    const errors = errorsOf(h);
    expect(errors).toHaveLength(1);
    expect(errors[0].reason).toMatch(/^server-busy：/);
    expect(errors[0].reason).toContain('负载上限');
    expect(h.posted.filter((m) => m.type === 'answer')).toEqual([]);
  });

  it('回答气泡里只有一句报错：判失败，不当成回答交回', async () => {
    const h = loadContent({ autoStepMs: 0 });
    h.send.onClick = () => h.addResponse('我们的服务器已达负载上限。请稍后再试。');
    h.fire({ type: 'ask', id: 'busy-2', prompt: '问一句', deepResearch: false });
    await untilWaiting(h);
    // 回答出来以后不再按正文扫报错：等它按写完收尾时，整条回答就是一句报错，才判失败。
    await until(() => {
      h.advance(2_000);
      return errorsOf(h).length > 0 || h.posted.some((m) => m.type === 'answer');
    });

    expect(h.posted.filter((m) => m.type === 'answer')).toEqual([]);
    expect(errorsOf(h)[0].reason).toMatch(/^server-busy：/);
  });

  it('长回答里提到「服务器繁忙」「出了点问题」：照常交回，不误判成报错', async () => {
    const h = loadContent({ autoStepMs: 0 });
    const long =
      '排查思路：高峰期服务器繁忙时，接口常回 503，页面上会显示出了点问题。' +
      '这时先看监控里的连接数和排队长度，再看上游依赖有没有超时；'.repeat(8);
    h.send.onClick = () => {
      const resp = h.addResponse(long);
      resp.append(new El('button', { attrs: { 'aria-label': 'Regenerate response' } }));
    };
    h.fire({ type: 'ask', id: 'long-1', prompt: '怎么排查', deepResearch: false });
    await untilWaiting(h);
    await until(() => {
      h.advance(500);
      return errorsOf(h).length > 0 || h.posted.some((m) => m.type === 'answer');
    });

    expect(errorsOf(h)).toEqual([]);
    expect(h.posted.filter((m) => m.type === 'answer')[0].text).toBe(long);
  });

  it('短回答开头就聊「服务器 overloaded 是什么意思」：照常交回，不判失败', async () => {
    // 2026-12-15 云端复审：回答开头提到 overloaded、出错了，整页扫报错就把正常回答判成失败。
    const h = loadContent({ autoStepMs: 0 });
    const reply =
      '服务器 overloaded 是什么意思？就是服务器负载太高、忙不过来，这时页面常说出错了。';
    h.send.onClick = () => {
      const resp = h.addResponse(reply);
      resp.append(new El('button', { attrs: { 'aria-label': 'Regenerate response' } }));
    };
    h.fire({ type: 'ask', id: 'overload-ok', prompt: 'overloaded 什么意思', deepResearch: false });
    await untilWaiting(h);
    await until(() => {
      h.advance(500);
      return errorsOf(h).length > 0 || h.posted.some((m) => m.type === 'answer');
    });

    expect(errorsOf(h)).toEqual([]);
    expect(h.posted.filter((m) => m.type === 'answer')[0].text).toBe(reply);
  });

  it('回答流式写到一半、开头是「Overloaded 指的是……出错了」：一直写完都不判失败', async () => {
    const h = loadContent({ autoStepMs: 0 });
    let body = null;
    let stop = null;
    h.send.onClick = () => {
      stop = h.root.append(new El('button', { attrs: { 'aria-label': 'Stop generating' } }));
      body = h.addResponse('Overloaded 指的是').querySelector('.markdown');
    };
    h.fire({ type: 'ask', id: 'overload-stream', prompt: '解释一下', deepResearch: false });
    await untilWaiting(h);
    h.advance(1_100);
    await new Promise((resolve) => setTimeout(resolve, 40));
    body.textContent = 'Overloaded 指的是服务器超载，Something went wrong 是它常见的提示。';
    h.advance(1_100);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(errorsOf(h)).toEqual([]);

    stop.isConnected = false;
    await until(() => {
      h.advance(1_000);
      return errorsOf(h).length > 0 || h.posted.some((m) => m.type === 'answer');
    });
    expect(errorsOf(h)).toEqual([]);
    expect(h.posted.filter((m) => m.type === 'answer')[0].text).toMatch(/^Overloaded 指的是/);
  });

  it('回答已经在写，页面弹出报错提示条：照样当场判失败', async () => {
    const h = loadContent({ autoStepMs: 0 });
    h.send.onClick = () => {
      h.root.append(new El('button', { attrs: { 'aria-label': 'Stop generating' } }));
      h.addResponse('第一节：');
    };
    h.fire({ type: 'ask', id: 'notice-busy', prompt: '问一句', deepResearch: false });
    await untilWaiting(h);
    // 同样的话写在普通 div 里、回答已出来时不扫；放进 role=alert 的提示条才算。
    h.root.append(new El('div', { text: 'Our servers are overloaded' }));
    h.advance(1_100);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(errorsOf(h)).toEqual([]);

    h.root.append(new El('div', { attrs: { role: 'alert' }, text: '我们的服务器已达负载上限。' }));
    h.advance(1_100);
    await until(() => errorsOf(h).length > 0);
    expect(errorsOf(h)[0].reason).toMatch(/^server-busy：/);
  });

  it('附件卡片的文件名叫「出错了.txt」：不算页面报错', async () => {
    const h = loadContent({ autoStepMs: 0 });
    h.inputArea.append(new El('div', { cls: 'input-area', text: '出错了.txt' }));
    h.send.onClick = () => {
      const resp = h.addResponse('收到附件。');
      resp.append(new El('button', { attrs: { 'aria-label': 'Regenerate response' } }));
    };
    h.fire({ type: 'ask', id: 'chip-1', prompt: '看看附件', deepResearch: false });
    await untilWaiting(h);
    await until(() => {
      h.advance(500);
      return errorsOf(h).length > 0 || h.posted.some((m) => m.type === 'answer');
    });
    expect(errorsOf(h)).toEqual([]);
  });

  it('左侧栏的历史会话标题叫「服务器繁忙排查」：不算页面报错，照常交回', async () => {
    const h = loadContent({ autoStepMs: 0 });
    const side = h.root.append(new El('conversations-list', { w: 260, h: 600 }));
    side.append(new El('div', { cls: 'conversation-title', text: '服务器繁忙排查' }));
    h.send.onClick = () => {
      const resp = h.addResponse('好的。');
      resp.append(new El('button', { attrs: { 'aria-label': 'Regenerate response' } }));
    };
    h.fire({ type: 'ask', id: 'side-1', prompt: '问一句', deepResearch: false });
    await untilWaiting(h);
    await until(() => {
      h.advance(500);
      return errorsOf(h).length > 0 || h.posted.some((m) => m.type === 'answer');
    });

    expect(errorsOf(h)).toEqual([]);
    expect(h.posted.filter((m) => m.type === 'answer')[0].text).toBe('好的。');
  });

  it('深度研究停止键消失后页面什么都没有、一直不动：5 分钟后判失败，原因写明页面不动了', async () => {
    const h = loadContent({ autoStepMs: 0 });
    const scene = deepScene(h);
    await deepToWaiting(h, 'stall-1');

    scene.stop.isConnected = false;
    scene.resp.isConnected = false;
    h.advance(4 * 60 * 1000);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(errorsOf(h)).toEqual([]);

    h.advance(61_000);
    await until(() => errorsOf(h).length > 0);
    const errors = errorsOf(h);
    expect(errors).toHaveLength(1);
    expect(errors[0].reason).toMatch(/^stalled：/);
    expect(errors[0].reason).toContain('页面不动了');
    expect(h.posted.some((m) => m.type === 'trace' && m.phase === '页面不动了')).toBe(true);
  });

  it('普通问答停止键一直在、回答 3 分钟一个字不涨：判失败，不干等到 5 分钟总时限', async () => {
    const h = loadContent({ autoStepMs: 0 });
    h.send.onClick = () => {
      h.root.append(new El('button', { attrs: { 'aria-label': 'Stop generating' } }));
      h.addResponse('正在');
    };
    h.fire({ type: 'ask', id: 'stall-2', prompt: '问一句', deepResearch: false });
    await untilWaiting(h);
    h.advance(2 * 60 * 1000);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(errorsOf(h)).toEqual([]);

    h.advance(61_000);
    await until(() => errorsOf(h).length > 0);
    expect(errorsOf(h)[0].reason).toMatch(/^stalled：/);
    expect(errorsOf(h)[0].reason).toContain('一个字没涨');
  });

  it('思考型模型停止键一直在、4 分钟一个字没出：还在想，不判卡住，出字后照常交回', async () => {
    const h = loadContent({ autoStepMs: 0 });
    let stop = null;
    let resp = null;
    h.send.onClick = () => {
      stop = h.root.append(new El('button', { attrs: { 'aria-label': 'Stop generating' } }));
      resp = h.root.append(new El('model-response', { w: 600, h: 200 }));
    };
    h.fire({ type: 'ask', id: 'think-1', prompt: '难题', deepResearch: false });
    await untilWaiting(h);
    h.advance(4 * 60 * 1000);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(errorsOf(h)).toEqual([]);

    resp.append(new El('div', { cls: 'markdown', text: '想好了：答案是 42。' }));
    stop.isConnected = false;
    await until(() => {
      h.advance(1_000);
      return errorsOf(h).length > 0 || h.posted.some((m) => m.type === 'answer');
    });
    expect(errorsOf(h)).toEqual([]);
    expect(h.posted.filter((m) => m.type === 'answer')[0].text).toBe('想好了：答案是 42。');
  });

  it('谷歌搜索 AI 模式脚本认报错的说法和这里一字不差', () => {
    const block = (src) => {
      const start = src.indexOf('const PAGE_PROBLEM_RULES');
      const end = src.indexOf('(function () {', start);
      return src.slice(start, end);
    };
    const aiMode = readFileSync(new URL('./ai-mode-content.js', import.meta.url), 'utf8');
    expect(block(CODE).length).toBeGreaterThan(100);
    expect(block(aiMode)).toBe(block(CODE));
  });
});

describe('Gemini 助手 content.js：带附件的题', () => {
  const FILES = [{ name: 'a.png', mime: 'image/png', size: 8, chunks: 1 }];

  it('先交附件、传完再填词点发送；附件模块拿到清单、上传时限和输入框', async () => {
    const calls = [];
    const attach = {
      upload: async (opts) => {
        calls.push({ opts, sentYet: h.posted.some((m) => m.step === '点发送') });
        return { ok: true };
      },
    };
    // 时钟走慢一点：交附件多看两次表，默认每看一次走 30 秒会把写回答的时限吃掉。
    const h = loadContent({ attach, autoStepMs: 1000 });
    h.send.onClick = () => h.addResponse('图里是一只猫');

    h.fire({ type: 'ask', id: 'f1', prompt: '图里是什么', files: FILES, uploadTimeoutMs: 90000 });
    await until(() => h.posted.some((m) => m.type === 'answer' || m.type === 'error'));

    expect(h.posted.filter((m) => m.type === 'error')).toEqual([]);
    expect(h.posted.find((m) => m.type === 'answer').text).toBe('图里是一只猫');
    expect(calls).toHaveLength(1);
    expect(calls[0].sentYet).toBe(false);
    expect(calls[0].opts).toMatchObject({ id: 'f1', files: FILES, uploadTimeoutMs: 90000 });
    expect(calls[0].opts.editor).toBe(h.editor);
    const steps = h.posted.filter((m) => m.type === 'progress').map((m) => m.step);
    expect(steps.indexOf('上传附件')).toBeLessThan(steps.indexOf('填入提示词'));
  });

  it('附件没传上去：照附件模块给的原因判失败，不发提示词', async () => {
    const attach = {
      upload: async () => ({
        ok: false,
        reason: 'attach-failed：页面提示附件上传失败（上传失败）',
      }),
    };
    const h = loadContent({ attach });
    let clicked = false;
    h.send.onClick = () => {
      clicked = true;
    };

    h.fire({ type: 'ask', id: 'f2', prompt: '图里是什么', files: FILES });
    await until(() => h.posted.some((m) => m.type === 'error'));

    expect(h.posted.find((m) => m.type === 'error').reason).toBe(
      'attach-failed：页面提示附件上传失败（上传失败）',
    );
    expect(clicked).toBe(false);
  });

  it('页面里没装上附件模块：判 attach-unsupported，不干等', async () => {
    const h = loadContent();
    h.fire({ type: 'ask', id: 'f3', prompt: '图里是什么', files: FILES });
    await until(() => h.posted.some((m) => m.type === 'error'));
    expect(h.posted.find((m) => m.type === 'error').reason).toMatch(/^attach-unsupported：/);
  });
});

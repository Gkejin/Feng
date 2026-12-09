import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

const CODE = readFileSync(
  new URL('../../plugins/gemini-bridge/extension/src/content.js', import.meta.url),
  'utf8',
);

type Listener = (msg: unknown, sender: unknown, sendResponse: (v?: unknown) => void) => void;
interface Posted {
  type: string;
  id?: string;
  reason?: string;
  text?: string;
  links?: unknown[];
  step?: string;
  [k: string]: unknown;
}

/* ---------- 极简假 DOM：只实现 content.js 用到的那一小套选择器/事件 ---------- */
interface AttrCmp {
  name: string;
  op: string;
  value: string;
  ci: boolean;
}
interface Part {
  tag: string;
  classes: string[];
  attrs: AttrCmp[];
}
interface ElEvent {
  type: string;
}

function parsePart(part: string): Part {
  const tagM = /^[a-zA-Z][\w-]*/.exec(part);
  const classes: string[] = [];
  for (const m of part.matchAll(/\.([\w-]+)/g)) classes.push(m[1]!);
  const attrs: AttrCmp[] = [];
  for (const m of part.matchAll(/\[([^\]]+)\]/g)) {
    const am = /^([\w-]+)(?:\s*([\^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]i]+))\s*(i)?)?$/.exec(
      m[1]!,
    );
    if (am) {
      attrs.push({
        name: am[1]!,
        op: am[2] ?? '',
        value: am[3] ?? am[4] ?? am[5] ?? '',
        ci: !!am[6],
      });
    }
  }
  return { tag: tagM ? tagM[0].toUpperCase() : '', classes, attrs };
}

function matchesPart(el: El, p: Part): boolean {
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
function splitParts(s: string): string[] {
  const out: string[] = [];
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

function matchesAny(el: El, sel: string): boolean {
  for (const simple of sel.split(',')) {
    const parts = splitParts(simple.trim());
    if (!parts.length) continue;
    if (!matchesPart(el, parsePart(parts[parts.length - 1]!))) continue;
    let cur: El | null = el.parent;
    let ok = true;
    for (let i = parts.length - 2; i >= 0; i--) {
      let found = false;
      while (cur) {
        if (matchesPart(cur, parsePart(parts[i]!))) {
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
  tag: string;
  classes: Set<string>;
  attrs: Record<string, string>;
  parent: El | null = null;
  children: El[] = [];
  text: string;
  isConnected = true;
  disabled = false;
  clicks = 0;
  onClick: (() => void) | null = null;
  listeners: Record<string, ((e: ElEvent) => void)[]> = {};

  constructor(
    tag: string,
    opts: { cls?: string; attrs?: Record<string, string>; text?: string } = {},
  ) {
    this.tag = tag.toUpperCase();
    this.classes = new Set((opts.cls ?? '').split(/\s+/).filter(Boolean));
    this.attrs = { ...(opts.attrs ?? {}) };
    this.text = opts.text ?? '';
  }
  append(child: El) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  getAttribute(k: string) {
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
  set textContent(v: string) {
    this.text = String(v);
    this.children = [];
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 };
  }
  focus() {
    return undefined;
  }
  addEventListener(type: string, fn: (e: ElEvent) => void) {
    (this.listeners[type] ||= []).push(fn);
  }
  dispatchEvent(e: ElEvent) {
    (this.listeners[e.type] ?? []).forEach((f) => f(e));
    return true;
  }
  click() {
    this.clicks++;
    if (this.onClick) this.onClick();
  }
  closest(sel: string) {
    const walk = (node: El | null): El | null => {
      while (node) {
        if (matchesAny(node, sel)) return node;
        node = node.parent;
      }
      return null;
    };
    return walk(this);
  }
  querySelector(sel: string) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  querySelectorAll(sel: string) {
    const out: El[] = [];
    const walk = (el: El) => {
      for (const c of el.children) {
        if (matchesAny(c, sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
}

interface PlanCard {
  card: El;
  plan: El;
  start: El;
  edit: El;
  remove: () => void;
}

interface Harness {
  fire(job: unknown): void;
  posted: Posted[];
  send: El;
  editor: El;
  root: El;
  addStartButton(label?: string): El;
  addResponse(text: string): El;
  addPlanCard(planText: string): PlanCard;
}

/** withDeepToggle=false 时页面上没有常驻的 Deep Research 开关，走「+」→「更多工具」→「Deep Research」三级菜单。 */
function loadContent(opts: { withDeepToggle?: boolean } = {}): Harness {
  const posted: Posted[] = [];
  let listener: Listener | undefined;
  const root = new El('div');
  // 输入框先建出来：假 document.execCommand 要把 insertText 的文本真写进去，
  // 这样「修改方案」时填的意见能被断言到。
  const editor = new El('div', { cls: 'ql-editor', attrs: { contenteditable: 'true' } });
  const doc: Record<string, unknown> = {
    visibilityState: 'visible',
    body: root,
    querySelector: (sel: string) => root.querySelector(sel),
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    createRange: () => ({ selectNodeContents: () => undefined }),
    execCommand: (cmd: string, _ui?: unknown, value?: unknown) => {
      if (cmd === 'insertText' && typeof value === 'string') editor.textContent = value;
      return true;
    },
  };
  const win: Record<string, unknown> = {
    addEventListener: () => undefined,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    getSelection: () => ({ removeAllRanges: () => undefined, addRange: () => undefined }),
  };
  class Ev {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  }
  const context: Record<string, unknown> = {
    chrome: {
      runtime: {
        onMessage: {
          addListener: (fn: Listener) => {
            listener = fn;
          },
        },
        sendMessage: (msg: Posted) => {
          posted.push(msg);
          return undefined;
        },
      },
    },
    window: win,
    document: doc,
    location: new URL('https://gemini.google.com/app'),
    Date,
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
    URL,
    setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms),
    Event: Ev,
    MouseEvent: Ev,
    PointerEvent: Ev,
    KeyboardEvent: Ev,
    InputEvent: Ev,
  };
  runInNewContext(CODE, context);
  if (!listener) throw new Error('content.js 没注册 onMessage');

  root.append(new El('rich-textarea')).append(editor);
  const send = new El('button', { cls: 'send-button' });
  root.append(send);
  if (opts.withDeepToggle !== false) {
    root.append(new El('button', { attrs: { 'aria-label': 'Deep Research' } }));
  }

  return {
    fire: (job) => listener!(job, undefined, () => undefined),
    posted,
    send,
    editor,
    root,
    addStartButton(label = '开始研究') {
      const btn = new El('button', { attrs: { 'aria-label': label }, text: label });
      root.append(btn);
      return btn;
    },
    addResponse(text) {
      const resp = new El('model-response');
      resp.append(new El('div', { cls: 'markdown', text }));
      root.append(resp);
      return resp;
    },
    addPlanCard(planText) {
      // 真实页面上的方案卡片：一块容器里放着方案正文和「修改方案」「开始研究」两个按钮。
      const card = new El('div', { cls: 'plan-card' });
      const plan = card.append(new El('div', { cls: 'markdown', text: planText }));
      const edit = card.append(
        new El('button', { attrs: { 'aria-label': '修改方案' }, text: '修改方案' }),
      );
      const start = card.append(
        new El('button', { attrs: { 'aria-label': '开始研究' }, text: '开始研究' }),
      );
      root.append(card);
      return {
        card,
        plan,
        start,
        edit,
        // 真实 DOM 里移除容器，里面的按钮也跟着不在文档里；假 DOM 要逐个标掉。
        remove: () => {
          const mark = (el: El): void => {
            el.isConnected = false;
            for (const kid of el.children) mark(kid);
          };
          mark(card);
        },
      };
    },
  };
}

/* ---------- 「+」→「更多工具」→「Deep Research」三级菜单的假页面 ---------- */
interface MenuFixture {
  plus: El;
  more: El | null;
  wrapper: El | null;
  deep: El | null;
}

/**
 * 摆出真实页面的结构：点「+」弹出 role=menu 的菜单，里面有「更多工具」条目；
 * 二级子菜单挂在另一层 cdk-overlay-pane 里，里面先有一层带同样文字的整行包装 div[role=button]，
 * 再是真正的 role=menuitem 条目——实现必须点条目本身，不能点外层包装。
 */
function addPlusAndMoreTools(
  h: Harness,
  expandOn: 'hover' | 'click' | 'none',
  label = 'Deep Research',
): MenuFixture {
  const fx: MenuFixture = {
    plus: new El('button', { attrs: { 'aria-label': '+' } }),
    more: null,
    wrapper: null,
    deep: null,
  };
  h.root.append(fx.plus);
  fx.plus.onClick = () => {
    if (fx.more) return;
    const panel = h.root.append(new El('div', { cls: 'cdk-overlay-pane' }));
    const menu = panel.append(new El('div', { attrs: { role: 'menu' } }));
    const more = menu.append(
      new El('button', {
        cls: 'mat-mdc-menu-item',
        attrs: { role: 'menuitem' },
        text: '更多工具',
      }),
    );
    fx.more = more;
    const expand = () => {
      if (fx.deep) return;
      const sub = panel.append(new El('div', { cls: 'cdk-overlay-pane' }));
      const subMenu = sub.append(new El('div', { attrs: { role: 'menu' } }));
      const wrapper = subMenu.append(new El('div', { attrs: { role: 'button' }, text: label }));
      fx.wrapper = wrapper;
      fx.deep = wrapper.append(
        new El('button', {
          cls: 'mat-mdc-menu-item',
          attrs: { role: 'menuitem' },
          text: label,
        }),
      );
    };
    if (expandOn === 'hover') {
      more.addEventListener('pointerenter', expand);
      more.addEventListener('mouseenter', expand);
    } else if (expandOn === 'click') {
      more.onClick = expand;
    }
  };
  return fx;
}

afterEach(() => vi.useRealTimers());

function useTimers() {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
}

describe('Gemini 扩展：深度研究点开始研究确认（功能代码）', () => {
  it('点发送后把「开始研究」只点一次，回答连续 60 秒不变且没有停止按钮才回执', async () => {
    useTimers();
    const h = loadContent();
    let startBtn: El | null = null;
    h.send.onClick = () => {
      startBtn = h.addStartButton('Start research');
    };

    h.fire({ type: 'ask', id: '1', prompt: '研究一下', deepResearch: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(startBtn).not.toBeNull();
    expect((startBtn as unknown as El).clicks).toBe(1);
    expect(h.posted.some((m) => m.type === 'error')).toBe(false);

    h.addResponse('研究结果');
    await vi.advanceTimersByTimeAsync(59_000);
    expect(h.posted.filter((m) => m.type === 'answer')).toEqual([]);

    await vi.advanceTimersByTimeAsync(3_000);
    const answers = h.posted.filter((m) => m.type === 'answer');
    expect(answers.length).toBe(1);
    expect(answers[0]!.text).toBe('研究结果');
    expect((startBtn as unknown as El).clicks).toBe(1);
  });

  it('找不到「开始研究」按钮时等满 120 秒后照常等回答，不报错', async () => {
    useTimers();
    const h = loadContent();
    // 题发出去了（真页面发出后会清空输入框，不再重发），但不出现开始研究按钮。
    h.send.onClick = () => {
      h.editor.textContent = '';
    };
    globalThis.setTimeout(() => h.addResponse('迟到结果'), 122_000);

    h.fire({ type: 'ask', id: '2', prompt: '研究一下', deepResearch: true });
    await vi.advanceTimersByTimeAsync(125_000);
    expect(h.posted.some((m) => m.type === 'error')).toBe(false);
    expect(h.posted.filter((m) => m.type === 'answer')).toEqual([]);

    await vi.advanceTimersByTimeAsync(61_000);
    const answers = h.posted.filter((m) => m.type === 'answer');
    expect(answers.length).toBe(1);
    expect(answers[0]!.text).toBe('迟到结果');
  });

  it('停止按钮可见时不回执，去掉后再稳定 60 秒才回执', async () => {
    useTimers();
    const h = loadContent();
    h.send.onClick = () => {
      h.addStartButton('开始研究');
    };

    h.fire({ type: 'ask', id: '3', prompt: '研究一下', deepResearch: true });
    await vi.advanceTimersByTimeAsync(1000);
    const resp = h.addResponse('研究中');
    const stop = new El('button', { attrs: { 'aria-label': 'Stop generating' } });
    resp.parent!.append(stop);

    await vi.advanceTimersByTimeAsync(70_000);
    expect(h.posted.filter((m) => m.type === 'answer')).toEqual([]);

    stop.isConnected = false;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(h.posted.filter((m) => m.type === 'answer').length).toBe(1);
  });
});

describe('Gemini 扩展：深度研究入口在「+」→「更多工具」二级子菜单里（功能代码）', () => {
  it('悬停「更多工具」展开二级子菜单后点 Deep Research，不点外层包装行', async () => {
    useTimers();
    const h = loadContent({ withDeepToggle: false });
    const fx = addPlusAndMoreTools(h, 'hover');
    h.send.onClick = () => {
      h.addStartButton('开始研究');
    };

    h.fire({ type: 'ask', id: 'menu-1', prompt: '研究一下', deepResearch: true });
    await vi.advanceTimersByTimeAsync(8000);

    expect(h.posted.some((m) => m.type === 'error')).toBe(false);
    expect(fx.deep).not.toBeNull();
    expect(fx.deep!.clicks).toBe(1);
    expect(fx.wrapper!.clicks).toBe(0);
    // 悬停就展开，不需要再点一次「更多工具」（点一下反而会把菜单收起）
    expect(fx.more!.clicks).toBe(0);

    h.addResponse('研究结果');
    await vi.advanceTimersByTimeAsync(70_000);
    const answers = h.posted.filter((m) => m.type === 'answer');
    expect(answers.length).toBe(1);
    expect(answers[0]!.text).toBe('研究结果');
  });

  it('只有点击才展开二级子菜单时，补一次点击也能找到并点 Deep Research', async () => {
    useTimers();
    const h = loadContent({ withDeepToggle: false });
    const fx = addPlusAndMoreTools(h, 'click');
    h.send.onClick = () => {
      h.addStartButton('开始研究');
    };

    h.fire({ type: 'ask', id: 'menu-2', prompt: '研究一下', deepResearch: true });
    await vi.advanceTimersByTimeAsync(8000);

    expect(h.posted.some((m) => m.type === 'error')).toBe(false);
    expect(fx.more!.clicks).toBe(1);
    expect(fx.deep!.clicks).toBe(1);

    h.addResponse('研究结果');
    await vi.advanceTimersByTimeAsync(70_000);
    expect(h.posted.filter((m) => m.type === 'answer').length).toBe(1);
  });

  it('中文「深度研究」条目也能找到并点开', async () => {
    useTimers();
    const h = loadContent({ withDeepToggle: false });
    const fx = addPlusAndMoreTools(h, 'hover', '深度研究');
    h.send.onClick = () => {
      h.addStartButton('开始研究');
    };

    h.fire({ type: 'ask', id: 'menu-3', prompt: '研究一下', deepResearch: true });
    await vi.advanceTimersByTimeAsync(8000);

    expect(h.posted.some((m) => m.type === 'error')).toBe(false);
    expect(fx.deep!.clicks).toBe(1);
  });

  it('二级子菜单始终不展开时报 page-changed:deep-research:deep-research', async () => {
    useTimers();
    const h = loadContent({ withDeepToggle: false });
    addPlusAndMoreTools(h, 'none');

    h.fire({ type: 'ask', id: 'menu-4', prompt: '研究一下', deepResearch: true });
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.posted.some((m) => m.type === 'error')).toBe(false);

    await vi.advanceTimersByTimeAsync(10_000);
    const errs = h.posted.filter((m) => m.type === 'error');
    expect(errs.length).toBe(1);
    expect(errs[0]!.reason).toBe('page-changed:deep-research:deep-research');
  });
});

describe('Gemini 扩展：深度研究两段交互（功能代码）', () => {
  it('方案卡片出现就把拟定方案回传，不当成回答、不报错', async () => {
    useTimers();
    const h = loadContent();
    h.send.onClick = () => {
      h.addPlanCard('第一版方案：先查三篇资料再写结论');
    };

    h.fire({ type: 'ask', id: 'plan-1', prompt: '研究一下', deepResearch: true });
    await vi.advanceTimersByTimeAsync(2000);

    const plans = h.posted.filter((m) => m.type === 'plan');
    expect(plans.length).toBe(1);
    expect(plans[0]!['plan']).toBe('第一版方案：先查三篇资料再写结论');
    // 方案不是最终报告：不能回 answer（回了 service worker 就关标签页了），也不能报错。
    expect(h.posted.filter((m) => m.type === 'answer')).toEqual([]);
    expect(h.posted.some((m) => m.type === 'error')).toBe(false);
  });

  it('点「修改方案」把意见发回同一会话，拿到新方案再回传一次', async () => {
    useTimers();
    const h = loadContent();
    let card: PlanCard | null = null;
    h.send.onClick = () => {
      if (card === null) {
        card = h.addPlanCard('第一版方案：只查三篇');
      } else {
        card.remove();
        card = h.addPlanCard('第二版方案：查十篇并做对比');
      }
    };

    h.fire({ type: 'ask', id: 'plan-2', prompt: '研究一下', deepResearch: true });
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.posted.filter((m) => m.type === 'plan').length).toBe(1);

    h.fire({ type: 'plan-action', id: 'plan-2', action: 'revise', feedback: '多查几篇，加对比' });
    await vi.advanceTimersByTimeAsync(5000);

    const plans = h.posted.filter((m) => m.type === 'plan');
    expect(plans.length).toBe(2);
    expect(plans[1]!['plan']).toBe('第二版方案：查十篇并做对比');
    // 意见填回同一个输入框并再点一次发送（第一次是交题）。
    expect(h.editor.textContent).toBe('多查几篇，加对比');
    expect(h.send.clicks).toBe(2);
    expect(h.posted.filter((m) => m.type === 'answer')).toEqual([]);
    expect(h.posted.some((m) => m.type === 'error')).toBe(false);
  });

  it('点「开始研究」后才等最终报告，连续 60 秒不变才回传全文', async () => {
    useTimers();
    const h = loadContent();
    let card: PlanCard | null = null;
    h.send.onClick = () => {
      card = h.addPlanCard('第一版方案：先查资料');
    };

    h.fire({ type: 'ask', id: 'plan-3', prompt: '研究一下', deepResearch: true });
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.posted.filter((m) => m.type === 'plan').length).toBe(1);
    // 没点「开始研究」之前不点它：审核权在调用方手上。
    const held = card as unknown as PlanCard;
    expect(held.start.clicks).toBe(0);
    expect(h.posted.filter((m) => m.type === 'answer')).toEqual([]);

    held.start.onClick = () => {
      h.addResponse('最终研究报告正文');
    };
    h.fire({ type: 'plan-action', id: 'plan-3', action: 'start' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(held.start.clicks).toBe(1);

    await vi.advanceTimersByTimeAsync(55_000);
    expect(h.posted.filter((m) => m.type === 'answer')).toEqual([]);

    await vi.advanceTimersByTimeAsync(10_000);
    const answers = h.posted.filter((m) => m.type === 'answer');
    expect(answers.length).toBe(1);
    expect(answers[0]!.text).toBe('最终研究报告正文');
    expect(held.start.clicks).toBe(1);
    expect(h.posted.some((m) => m.type === 'error')).toBe(false);
  });

  it('审方案等了 70 分钟（超过研究时限 60 分钟）：研究时限从点「开始研究」起重新算，50 分钟后的报告照样收回', async () => {
    useTimers();
    const h = loadContent();
    let card: PlanCard | null = null;
    h.send.onClick = () => {
      card = h.addPlanCard('第一版方案：先查资料');
    };
    h.fire({ type: 'ask', id: 'plan-long', prompt: '研究一下', deepResearch: true });
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.posted.filter((m) => m.type === 'plan').length).toBe(1);

    // 调用方（人）过了 70 分钟才审完：这段不算研究时间，不报超时。
    await vi.advanceTimersByTimeAsync(70 * 60_000);
    expect(h.posted.some((m) => m.type === 'error')).toBe(false);

    const held = card as unknown as PlanCard;
    held.start.onClick = () => {
      globalThis.setTimeout(() => h.addResponse('迟到的研究报告'), 50 * 60_000);
    };
    h.fire({ type: 'plan-action', id: 'plan-long', action: 'start' });
    await vi.advanceTimersByTimeAsync(50 * 60_000 + 70_000);
    expect(h.posted.some((m) => m.type === 'error')).toBe(false);
    const answers = h.posted.filter((m) => m.type === 'answer');
    expect(answers.length).toBe(1);
    expect(answers[0]!.text).toBe('迟到的研究报告');
  });
});

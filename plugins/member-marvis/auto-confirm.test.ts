/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import { createContext, runInContext } from 'node:vm';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const { createMarvisDriver } = await import('./driver.mjs');
type Any = any;

class OfflineElement {
  parentElement: Any = null;
  children: Any[] = [];
  attributes: Record<string, string> = {};
  className = '';
  disabled = false;
  clicks = 0;
  onClick: Any = null;
  id: string;
  tagName: string;
  text: string;
  style = { cssText: '' };

  constructor(
    tagName: string,
    text = '',
    attributes: Record<string, string> = {},
    parent: Any = null,
  ) {
    this.tagName = tagName;
    this.id = attributes['id'] ?? '';
    this.text = text;
    this.attributes = attributes;
    this.parentElement = parent;
    parent?.children.push(this);
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  get innerText(): string {
    return this.textContent;
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
    if (name === 'id') this.id = value;
  }
  appendChild(child: Any) {
    child.parentElement = this;
    this.children.push(child);
  }
  remove() {
    if (this.parentElement) {
      const i = this.parentElement.children.indexOf(this);
      if (i >= 0) this.parentElement.children.splice(i, 1);
      this.parentElement = null;
    }
  }
  matches(selector: string): boolean {
    return selector.split(',').some((part) => {
      const item = part.trim();
      if (item === '*') return true;
      if (item.startsWith('[dt-eid='))
        return this.getAttribute('dt-eid') === /"([^"]+)"/.exec(item)?.[1];
      if (item === '[dt-eid]') return this.getAttribute('dt-eid') !== null;
      if (item.startsWith('[role='))
        return this.getAttribute('role') === /"([^"]+)"/.exec(item)?.[1];
      if (item.startsWith('[class*='))
        return this.className.includes(/"([^"]+)"/.exec(item)?.[1] ?? '\0');
      if (item.startsWith('.')) return this.className.split(/\s+/).includes(item.slice(1));
      if (item.startsWith('#')) return this.id === item.slice(1);
      return item.toUpperCase() === String(this.tagName).toUpperCase();
    });
  }
  descendants(): Any[] {
    return this.children.flatMap((c) => [c, ...c.descendants()]);
  }
  querySelectorAll(selector: string): Any[] {
    return this.descendants().filter((e) => e.matches(selector));
  }
  querySelector(selector: string): Any {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  click() {
    this.clicks += 1;
    this.onClick?.();
  }
}

function createPage() {
  const body = new OfflineElement('body');
  const document: Any = {
    body,
    querySelectorAll: (s: string) => body.querySelectorAll(s),
    querySelector: (s: string) => body.querySelector(s),
    getElementById: (id: string) => body.descendants().find((e) => e.id === id) ?? null,
    createElement: (tag: string) => new OfflineElement(tag),
  };
  const context = createContext({
    document,
    window: { innerHeight: 800 },
    Node: { DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    setTimeout,
    clearTimeout,
  });
  return { body, document, context };
}

function setupConfirmCard(body: Any, opts: Any = {}) {
  const sidebar = new OfflineElement('div', '', { 'dt-eid': 'sidebar_conversation_item' }, body);
  sidebar.className = '_active_';
  (sidebar as Any).__reactFiber = { key: 'conv_t', return: null };
  if (opts.onSwitch) sidebar.onClick = opts.onSwitch;
  new OfflineElement('div', '', { 'dt-eid': 'chat_input' }, body);
  new OfflineElement('div', '', { 'dt-eid': 'xiaobao_user_message_content' }, body);
  new OfflineElement('div', '', { 'dt-eid': 'xiaobao_agent_card' }, body);
  const eid = opts.file
    ? 'xiaobao_ask_user_file'
    : opts.pick
      ? 'xiaobao_ask_user_text'
      : 'xiaobao_ask_user_confirm';
  const card = new OfflineElement('div', '', { 'dt-eid': eid }, body);
  const label = new OfflineElement('div', opts.text ?? '确认吗', {}, card);
  const yesEid = opts.file
    ? 'xiaobao_ask_user_file_confirm_btn'
    : opts.pick
      ? 'xiaobao_ask_user_text_confirm_btn'
      : 'xiaobao_ask_user_confirm_yes_btn';
  const yes = new OfflineElement(
    'button',
    opts.confirmed ? '已确认' : '确认',
    { 'dt-eid': yesEid },
    card,
  );
  const cancel = new OfflineElement('button', '取消', { 'dt-eid': eid + '_cancel_btn' }, card);
  if (opts.confirmed) cancel.disabled = true;
  if (opts.file) {
    yes.disabled = true;
    const selectAll = new OfflineElement(
      'button',
      '全选',
      { 'dt-eid': 'xiaobao_ask_user_file_select_all' },
      card,
    );
    selectAll.onClick = () => {
      yes.disabled = false;
    };
  }
  if (opts.pick) {
    // 选项卡：确认按钮一开始禁用，选中一项才可点。
    yes.disabled = true;
    const options = (Array.isArray(opts.options) ? opts.options : ['方式甲']).map(
      (text: string) => {
        const option = new OfflineElement('div', text, { role: 'option' }, card);
        option.onClick = () => {
          yes.disabled = false;
        };
        return option;
      },
    );
    return { sidebar, card, label, yes, cancel, options };
  }
  return { sidebar, card, label, yes, cancel };
}

function makeDriver(dataDir: string, page: Any, hooks: Any = {}): Any {
  class FakeWebSocket {
    onopen: Any = null;
    onmessage: Any = null;
    onclose: Any = null;
    calls = 0;
    constructor() {
      setTimeout(() => this.onopen?.(), 0);
    }
    send(raw: string) {
      const msg = JSON.parse(raw);
      hooks.onCommand?.(String(msg.method ?? ''), msg.params);
      const expr = String(msg.params?.expression ?? '');
      const n = this.calls++;
      setTimeout(() => {
        try {
          const forced = hooks.onEval?.(expr, n, this);
          if (forced?.error) {
            this.onmessage?.({
              data: JSON.stringify({
                id: msg.id,
                result: { exceptionDetails: { text: forced.error } },
              }),
            });
            return;
          }
          const value = expr === '1+1' ? 2 : runInContext(expr, page.context);
          void Promise.resolve(value).then((result) => {
            this.onmessage?.({
              data: JSON.stringify({ id: msg.id, result: { result: { value: result } } }),
            });
          });
        } catch (error) {
          this.onmessage?.({
            data: JSON.stringify({
              id: msg.id,
              result: { exceptionDetails: { text: String(error) } },
            }),
          });
        }
      }, 0);
    }
    close() {
      this.onclose?.();
    }
  }
  return createMarvisDriver({
    fetch: ((url: string) =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve(
            String(url).endsWith('/json/list')
              ? [
                  {
                    type: 'page',
                    url: 'https://marvis.invalid/',
                    webSocketDebuggerUrl: 'ws://offline',
                  },
                ]
              : {},
          ),
      })) as Any,
    WebSocket: FakeWebSocket as Any,
    ...({ dataDir } as Any),
    // 等跑完那一组按小间隔轮询，单测不用真等 30 秒。
    pollMs: hooks.pollMs,
    pollAttempts: hooks.pollAttempts,
    log: hooks.log ?? (() => undefined),
  });
}

function progressPath(dataDir: string) {
  return join(dataDir, 'marvis-confirm-progress.json');
}
function readProgress(dataDir: string): Any {
  try {
    return JSON.parse(readFileSync(progressPath(dataDir), 'utf8'));
  } catch {
    return null;
  }
}
function seedProgress(dataDir: string, data: Any) {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(progressPath(dataDir), JSON.stringify(data), 'utf8');
}

describe('Marvis 自动确认可中断：每张卡记进度，重启先重查', () => {
  it('中途抛错后进度停在对应步骤', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'marvis-int-step-'));
    try {
      const page = createPage();
      setupConfirmCard(page.body, { file: true, text: '删除文件' });
      const driver = makeDriver(dataDir, page, {
        // PAGE_PRELUDE 里也有全选按钮的选择器，必须只匹配这一步动态生成的表达式。
        onEval: (expr: string) =>
          expr.includes('needPick: infoNow.needPick === true')
            ? { error: '模拟页面脚本出错' }
            : null,
      });
      let threw = false;
      try {
        await driver.clickCard('conv_t', 'xiaobao_ask_user_file', 'confirm');
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
      expect(readProgress(dataDir)?.step).toBe('selecting');
      await driver.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('重启后卡片已确认则清记录不再点，并去掉残留的小标', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'marvis-int-done-'));
    try {
      const page = createPage();
      const c = setupConfirmCard(page.body, { text: '确认吗', confirmed: true });
      new OfflineElement('div', '风在帮你自动确认', { id: 'feng-auto-confirm-badge' }, page.body);
      seedProgress(dataDir, {
        txnId: 'xiaobao_ask_user_confirm@1',
        cardId: 'xiaobao_ask_user_confirm',
        sessionId: 'conv_t',
        choice: 'confirm',
        step: 'confirming',
        at: 1,
      });
      const driver = makeDriver(dataDir, page);
      const result = await driver.recoverProgress();
      expect(result.state).toBe('done');
      expect(readProgress(dataDir)).toBe(null);
      expect(c.yes.clicks).toBe(0);
      expect(page.document.getElementById('feng-auto-confirm-badge')).toBe(null);
      await driver.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('卡片编号变了则放弃不点，并记一条日志', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'marvis-int-changed-'));
    try {
      const page = createPage();
      const c = setupConfirmCard(page.body, { text: '老问题' });
      const probe = makeDriver(dataDir, page);
      const before = await probe.listPendingCards('conv_t');
      const cardId = String(before[0].cardId);
      await probe.dispose();

      const logs: string[] = [];
      let changed = false;
      const driver = makeDriver(dataDir, page, {
        log: (m: string) => logs.push(m),
        onEval: (expr: string) => {
          if (!changed && expr.includes('cardById')) {
            changed = true;
            c.label.text = '新问题'; // 卡片指纹变了，原编号认不出来
          }
          return null;
        },
      });
      let threw = false;
      try {
        await driver.clickCard('conv_t', cardId, 'confirm');
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
      expect(c.yes.clicks).toBe(0);
      expect(logs.some((m) => m.includes('卡片编号对不上'))).toBe(true);
      expect(readProgress(dataDir)).toBe(null);
      await driver.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('卡上三个方案时不替你选：一项都不点、确认也不点，标成要本人选', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'marvis-int-pick-'));
    try {
      const page = createPage();
      const c = setupConfirmCard(page.body, {
        pick: true,
        text: '用哪种方式改？',
        options: ['方式甲', '方式乙', '方式丙'],
      });
      const driver = makeDriver(dataDir, page);
      let caught: Any = null;
      try {
        await driver.clickCard('conv_t', 'xiaobao_ask_user_text', 'confirm');
      } catch (error) {
        caught = error;
      }
      expect(caught?.code).toBe('needs_human_options');
      expect(caught?.options).toEqual(['方式甲', '方式乙', '方式丙']);
      expect(c.options.map((item: Any) => item.clicks)).toEqual([0, 0, 0]);
      expect(c.yes.clicks).toBe(0);
      expect(c.cancel.clicks).toBe(0);
      // 进度留成「要本人选」，不再立刻清掉：重启后才认得出这张卡是留给本人的。
      expect(readProgress(dataDir)?.step).toBe('needs_human');
      await driver.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('多方案卡标成要本人选后重启：不再重复叫、也不替人选，本人挑过才清记录', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'marvis-int-human-'));
    try {
      const page = createPage();
      const c = setupConfirmCard(page.body, {
        pick: true,
        text: '用哪种方式改？',
        options: ['方式甲', '方式乙', '方式丙'],
      });
      const first: Any = makeDriver(dataDir, page);
      let caught: Any = null;
      try {
        await first.clickCard('conv_t', 'xiaobao_ask_user_text', 'confirm');
      } catch (error) {
        caught = error;
      }
      expect(caught?.code).toBe('needs_human_options');
      const saved = readProgress(dataDir);
      expect(saved?.step).toBe('needs_human');
      expect(saved?.cardId).toBe('xiaobao_ask_user_text');
      expect(saved?.options).toEqual(['方式甲', '方式乙', '方式丙']);
      await first.dispose();

      // 重启：记录还在，仍报「要本人选」；一轮恢复一项都不点，也不当已经处理完。
      const second: Any = makeDriver(dataDir, page);
      expect((await second.recoverProgress())?.state).toBe('needs_human');
      expect(readProgress(dataDir)?.step).toBe('needs_human');
      expect(c.options.map((item: Any) => item.clicks)).toEqual([0, 0, 0]);
      expect(c.yes.clicks).toBe(0);
      expect(c.cancel.clicks).toBe(0);
      // 再重启一次也一样：不因为进程重来就把这张卡当新的再叫一遍。
      expect((await second.recoverProgress())?.state).toBe('needs_human');
      expect(readProgress(dataDir)?.step).toBe('needs_human');
      await second.dispose();

      // 本人自己挑过（卡已确认）：记录才清掉。
      c.yes.text = '已确认';
      c.cancel.disabled = true;
      const third: Any = makeDriver(dataDir, page);
      expect((await third.recoverProgress())?.state).toBe('done');
      expect(readProgress(dataDir)).toBe(null);
      expect(c.yes.clicks).toBe(0);
      await third.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('requires_action 等着时重启：接着等不当跑完，记录留到真跑完', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'marvis-int-action-'));
    try {
      const page = createPage();
      const c = setupConfirmCard(page.body, { text: '这条改动要现在执行吗？' });
      c.sidebar.setAttribute('dt-params', 'status=requires_action');
      const probe: Any = makeDriver(dataDir, page);
      const listed: Any = await probe.listPendingCards('conv_t');
      const cardId = String(listed[0]?.cardId);
      await probe.dispose();
      const record = {
        txnId: cardId + '@1',
        cardId,
        sessionId: 'conv_t',
        choice: 'confirm',
        step: 'confirming',
        at: 1,
      };
      seedProgress(dataDir, record);
      const driver: Any = makeDriver(dataDir, page, { pollMs: 1, pollAttempts: 2 });
      // 卡还在、会话 requires_action：接着等，绝不当跑完，也不点确认。
      expect((await driver.recoverProgress())?.state).toBe('waiting');
      expect(c.yes.clicks).toBe(0);
      expect(c.cancel.clicks).toBe(0);
      // 卡片当下不在列表（还没渲染/在别的轮次）但会话仍 requires_action：保留记录，下次再查。
      seedProgress(dataDir, { ...record, cardId: 'xiaobao_ask_user_text#text|0|别的卡' });
      expect((await driver.recoverProgress())?.state).toBe('waiting');
      expect(readProgress(dataDir)?.step).toBe('confirming');
      // 等跑完那一步也认 requires_action：不算跑完，继续等。
      expect(await driver.waitDone('conv_t')).toBe(false);
      // 真跑完了（状态回到 completed）才算跑完。
      c.sidebar.setAttribute('dt-params', 'status=completed');
      expect(await driver.waitDone('conv_t')).toBe(true);
      expect(c.yes.clicks).toBe(0);
      await driver.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('peek 只读不硬仿真焦点：开驱动不开焦点仿真，真点卡时才开、点完关', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'marvis-focus-emu-'));
    try {
      const page = createPage();
      // 补上真实页面有的两个属性，peek 按它报 focused。
      page.document.visibilityState = 'visible';
      page.document.hasFocus = () => true;
      const commands: string[] = [];
      const driver = makeDriver(dataDir, page, {
        onCommand: (method: string) => commands.push(method),
      });
      // 只读不点：绝不能硬把焦点仿真开起来，focused 就该跟真实焦点一致。
      expect((await driver.peek())?.focused).toBe(true);
      expect(commands.filter((m) => m === 'Emulation.setFocusEmulationEnabled')).toEqual([]);
      // 页面失焦：focused 如实变 false，服务层「后台才点别的会话」的判断才走得到。
      page.document.hasFocus = () => false;
      expect((await driver.peek())?.focused).toBe(false);
      // 真点卡：点的时候开仿真、点完关掉，别留在那儿骗下一次 peek。
      const c = setupConfirmCard(page.body, { text: '确认吗' });
      await driver.clickCard('conv_t', 'xiaobao_ask_user_confirm', 'confirm');
      expect(commands.filter((m) => m === 'Emulation.setFocusEmulationEnabled')).toEqual([
        'Emulation.setFocusEmulationEnabled',
        'Emulation.setFocusEmulationEnabled',
      ]);
      expect(c.yes.clicks).toBe(1);
      expect((await driver.peek())?.focused).toBe(false);
      await driver.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

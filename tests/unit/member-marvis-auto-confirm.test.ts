/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { createContext, runInContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

const driverPromise = import('../../plugins/member-marvis/fake-driver.mjs');
const corePromise = import('../../plugins/member-marvis/index.mjs');

type Card = Record<string, any>;

class OfflineElement {
  parentElement: OfflineElement | null = null;
  children: OfflineElement[] = [];
  attributes: Record<string, string> = {};
  className = '';
  disabled = false;
  clicks = 0;
  onClick: (() => void) | null = null;
  id: string;

  constructor(
    readonly tagName: string,
    text = '',
    attributes: Record<string, string> = {},
    parent: OfflineElement | null = null,
  ) {
    this.text = text;
    this.attributes = attributes;
    this.parentElement = parent;
    this.id = attributes['id'] ?? '';
    parent?.children.push(this);
  }

  text: string;

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join('');
  }

  get innerText(): string {
    return this.textContent;
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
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
      return item.toUpperCase() === this.tagName;
    });
  }

  descendants(): OfflineElement[] {
    return this.children.flatMap((child) => [child, ...child.descendants()]);
  }

  querySelectorAll(selector: string): OfflineElement[] {
    return this.descendants().filter((element) => element.matches(selector));
  }

  querySelector(selector: string): OfflineElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  click() {
    this.clicks += 1;
    this.onClick?.();
  }
}

function card(cardId: string, extra: Card = {}): Card {
  return {
    cardId,
    fingerprint: `confirm|0|${cardId}`,
    type: 'confirm',
    text: `是否确认 ${cardId}`,
    raw: `是否确认 ${cardId}`,
    options: ['确认', '取消'],
    ...extra,
  };
}

async function harness(values: Record<string, unknown> = {}, options: Card = {}) {
  const [driverModule, coreModule] = await Promise.all([driverPromise, corePromise]);
  const driver = (driverModule.createFakeMarvisDriver as any)();
  const events: { event: string; payload: any }[] = [];
  const service = (coreModule.createMarvisService as any)({
    driver,
    settings: { values },
    emit(event: string, payload: any) {
      events.push({ event, payload });
    },
    autoConfirmMs: 20,
    maxAutoRetries: 2,
    maxConnectRetries: 2,
    ...options,
  });
  return { driver, service, events };
}

async function runningSession(driver: any, service: any, cards: Card[]) {
  await service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId: 'mine' });
  const created = await driver.createConversation('offline');
  driver.conversations.get(created.sessionId).cards = cards;
  service.sessions.get('mine').conversationId = created.sessionId;
  return created.sessionId as string;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('member-marvis 自动确认（fake driver 与离线 DOM）', () => {
  it('默认开启：文件全选、选项首项、普通卡均自动确认并留审计', async () => {
    const { driver, service, events } = await harness();
    try {
      const conversationId = await runningSession(driver, service, [
        card('file', {
          type: 'file',
          fingerprint: 'file|0|删除文件',
          disabled: true,
          needSelect: true,
        }),
        card('text', {
          type: 'text',
          fingerprint: 'text|0|选择方式',
          disabled: true,
          needPick: true,
          options: ['方式甲'],
        }),
        card('plain'),
      ]);
      await service.runAutoConfirm();
      expect(driver.actions).toEqual([
        { sessionId: conversationId, cardId: 'file', action: 'select-all' },
        { sessionId: conversationId, cardId: 'text', action: 'pick-option', option: '方式甲' },
      ]);
      expect(driver.clicks.map((item: { cardId: string }) => item.cardId)).toEqual([
        'file',
        'text',
        'plain',
      ]);
      const audits = events.filter((item) => item.event === 'audit/entry');
      expect(audits).toHaveLength(3);
      expect(audits.every((item) => item.payload.payload.automatic === true)).toBe(true);
    } finally {
      await service.dispose();
    }
  });

  it('自动确认复用并撤回原审批，不另建审批队列', async () => {
    const { driver, service, events } = await harness();
    try {
      const answer = await service.handleAcpCommand({
        op: 'prompt',
        memberId: 'marvis',
        sessionId: 'mine',
        text: '确认-批准',
      });
      expect(answer.approvalCards).toHaveLength(1);
      const approvalId = answer.approvalCards[0].approvalId as string;
      await service.runAutoConfirm();
      expect(service.approvals.has(approvalId)).toBe(false);
      expect(
        events.some(
          (item) =>
            item.event === 'approvals/command' &&
            item.payload.op === 'withdraw' &&
            item.payload.approvalId === approvalId,
        ),
      ).toBe(true);
      expect(driver.clicks).toHaveLength(1);
    } finally {
      await service.dispose();
    }
  });

  it('设置关闭时不列表、不点击，原有审批仍保留', async () => {
    const values = { 'autoConfirm.marvis': false };
    // 宿主传入的是 settings:service 提供函数，不能只支持普通对象。
    const { driver, service } = await harness(
      {},
      { settings: () => ({ all: () => ({ values }) }) },
    );
    expect(service.autoConfirmEnabled()).toBe(false);
    try {
      await service.handleAcpCommand({
        op: 'prompt',
        memberId: 'marvis',
        sessionId: 'mine',
        text: '确认-批准',
      });
      const list = vi.spyOn(driver, 'listPendingCards');
      await service.runAutoConfirm();
      expect(driver.clicks).toEqual([]);
      expect(list).not.toHaveBeenCalled();
      expect(service.approvals.size).toBe(1);
    } finally {
      await service.dispose();
    }
  });

  it('历史、禁用、测试标记卡不点，也不误关本成员会话', async () => {
    const { driver, service } = await harness();
    try {
      const conversationId = await runningSession(driver, service, [
        card('history', { historical: true }),
        card('done', { raw: '已确认：旧卡' }),
        card('disabled', { disabled: true }),
        card('test', { test: true }),
      ]);
      driver.conversations.get(conversationId).status = 'running';
      await service.runAutoConfirm();
      expect(driver.clicks).toEqual([]);
      expect(driver.actions).toEqual([]);
      expect(service.sessions.has('mine')).toBe(true);
    } finally {
      await service.dispose();
    }
  });

  it('requires_action（有卡等本人确认）不算跑完：轮询多轮也不关会话', async () => {
    const { driver, service } = await harness();
    try {
      const conversationId = await runningSession(driver, service, []);
      driver.conversations.get(conversationId).status = 'requires_action';
      const readsBefore = Number(driver.reads.length);
      await service.runAutoConfirm();
      await service.runAutoConfirm();
      await service.runAutoConfirm();
      await service.runAutoConfirm();
      // 多轮都看到 requires_action，会话不能按「跑完」关掉，卡片才有机会被读到。
      expect(Number(driver.reads.length)).toBeGreaterThanOrEqual(readsBefore + 4);
      expect(service.sessions.has('mine')).toBe(true);
    } finally {
      await service.dispose();
    }
  });

  it('跑完（completed）的会话才按跑完关掉', async () => {
    const { driver, service } = await harness();
    try {
      const conversationId = await runningSession(driver, service, []);
      driver.conversations.get(conversationId).status = 'completed';
      await service.runAutoConfirm();
      expect(service.sessions.has('mine')).toBe(false);
    } finally {
      await service.dispose();
    }
  });

  it('单卡点击失败最多重试两次，不无限点', async () => {
    const { driver, service } = await harness();
    try {
      await runningSession(driver, service, [card('stuck')]);
      const click = vi.spyOn(driver, 'clickCard').mockRejectedValue(new Error('offline failure'));
      await service.runAutoConfirm();
      await service.runAutoConfirm();
      await service.runAutoConfirm();
      expect(click).toHaveBeenCalledTimes(2);
      expect(service.sessions.has('mine')).toBe(true);
    } finally {
      await service.dispose();
    }
  });

  it('同一张卡还在待确认列表里就只点一次，卡从列表消失后才清记录', async () => {
    const { driver, service, events } = await harness();
    try {
      const conversationId = await runningSession(driver, service, [card('repeat')]);
      // 点成功但不把卡标成已答：假驱动每轮都把同一张卡列出来。
      const click = vi
        .spyOn(driver, 'clickCard')
        .mockResolvedValue({ ok: true, choice: 'confirm' } as any);
      for (let i = 0; i < 3; i += 1) await service.runAutoConfirm();
      expect(click).toHaveBeenCalledTimes(1);
      const audits = events.filter((item) => item.event === 'audit/entry');
      expect(audits).toHaveLength(1);
      expect([...service.autoClickedCards]).toEqual(['mine|confirm|0|repeat']);
      // 卡从列表消失后，这条「已点」记录才清掉。
      driver.conversations.get(conversationId).cards = [];
      await service.runAutoConfirm();
      expect([...service.autoClickedCards]).toEqual([]);
    } finally {
      await service.dispose();
    }
  });

  it('点不上到上限只提醒一次，之后不再点这张卡', async () => {
    const { driver, service, events } = await harness();
    try {
      await runningSession(driver, service, [card('stuck2')]);
      const click = vi.spyOn(driver, 'clickCard').mockRejectedValue(new Error('offline failure'));
      for (let i = 0; i < 4; i += 1) await service.runAutoConfirm();
      expect(click).toHaveBeenCalledTimes(2);
      const notices = events.filter(
        (item) =>
          item.event === 'dispatch/notice' && String(item.payload.message).includes('自动点不上'),
      );
      expect(notices).toHaveLength(1);
      expect(String(notices[0]?.payload.message)).toContain('本人到 Marvis');
    } finally {
      await service.dispose();
    }
  });

  it('连接失败达到上限后停止自动确认', async () => {
    const { driver, service, events } = await harness();
    try {
      service.sessions.set('mine', {
        id: 'mine',
        conversationId: 'conv_offline',
        status: 'running',
        taskId: 'mine',
      });
      const connect = vi
        .spyOn(driver, 'connect')
        .mockRejectedValue(new Error('offline disconnected'));
      await service.runAutoConfirm();
      await service.runAutoConfirm();
      await service.runAutoConfirm();
      expect(connect).toHaveBeenCalledTimes(2);
      expect(
        events.some(
          (item) =>
            item.event === 'dispatch/notice' && item.payload.message.includes('连接失败 2 次'),
        ),
      ).toBe(true);
    } finally {
      await service.dispose();
    }
  });

  it('自动确认不会抢人工审批，也不操作无关会话', async () => {
    const { driver, service } = await harness();
    try {
      await service.handleAcpCommand({
        op: 'prompt',
        memberId: 'marvis',
        sessionId: 'mine',
        text: '确认-批准',
      });
      const conversationId = [...driver.conversations.keys()][0] as string;
      const other = await driver.createConversation('确认-批准');
      driver.conversations.set('conv_unrelated', {
        sessionId: 'conv_unrelated',
        status: 'running',
        cards: [card('other')],
      });
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const originalClick = driver.clickCard.bind(driver);
      // eslint-disable-next-line @typescript-eslint/no-misused-promises
      const click = vi.spyOn(driver, 'clickCard').mockImplementation(async (...args: any[]) => {
        await gate;
        return originalClick(...args);
      });
      const approvalId = [...service.approvals.keys()][0] as string;
      const decision = service.handleApprovalDecision({ approvalId, allowed: false });
      await Promise.resolve();
      await service.runAutoConfirm();
      expect(click).toHaveBeenCalledTimes(1);
      expect(click).toHaveBeenCalledWith(conversationId, 'ask-1', 'cancel');
      release?.();
      await decision;
      expect(driver.clicks).toEqual([
        { sessionId: conversationId, cardId: 'ask-1', choice: 'cancel' },
      ]);
      expect(driver.conversations.get(String(other.sessionId)).cards[0].answered).not.toBe(true);
      expect(driver.conversations.get('conv_unrelated').cards[0].answered).not.toBe(true);
    } finally {
      await service.dispose();
    }
  });

  it('同一轮只允许一个自动确认任务，关闭后开启可继续', async () => {
    const values: Record<string, unknown> = { 'autoConfirm.marvis': false };
    const { driver, service } = await harness(values);
    try {
      await runningSession(driver, service, [card('plain')]);
      await service.runAutoConfirm();
      values['autoConfirm.marvis'] = true;
      const first = service.runAutoConfirm();
      const second = service.runAutoConfirm();
      expect(first).toBe(second);
      await first;
      expect(driver.clicks).toHaveLength(1);
    } finally {
      await service.dispose();
    }
  });

  it('卡上三个方案留给本人选：不点、审批卡带方案清单、只通知一次', async () => {
    const { driver, service, events } = await harness();
    try {
      await runningSession(driver, service, [
        card('pick3', {
          type: 'text',
          fingerprint: 'text|0|用哪种方式改？',
          text: '用哪种方式改？',
          raw: '用哪种方式改？\n1. 方式甲\n2. 方式乙\n3. 方式丙',
          question: '用哪种方式改？',
          disabled: true,
          needPick: true,
          optionCount: 3,
          options: ['方式甲', '方式乙', '方式丙'],
        }),
      ]);
      await service.runAutoConfirm();
      await service.runAutoConfirm();
      await service.runAutoConfirm();
      expect(driver.clicks).toEqual([]);
      expect(driver.actions).toEqual([]);
      const attention = events.filter(
        (item) =>
          item.event === 'member/attention' && item.payload.title === 'Marvis 有张卡要挑方案',
      );
      expect(attention).toHaveLength(1);
      expect(attention[0]).toBeDefined();
      expect(attention[0]?.payload.reason).toBe('waiting_answer');
      expect(attention[0]?.payload.body).toContain('用哪种方式改？');
      expect(attention[0]?.payload.body).toContain('3. 方式丙');
      const enqueued = events.filter(
        (item) => item.event === 'approvals/command' && item.payload.op === 'enqueue',
      );
      expect(enqueued).toHaveLength(1);
      expect(enqueued[0]).toBeDefined();
      expect(String(enqueued[0]?.payload.card.command)).toContain('方式乙');
      expect(service.approvals.size).toBe(1);
      expect(service.sessions.has('mine')).toBe(true);
    } finally {
      await service.dispose();
    }
  });

  it('只有一个确认按钮的卡照旧自动点，不惊动本人', async () => {
    const { driver, service, events } = await harness();
    try {
      const conversationId = await runningSession(driver, service, [card('plain')]);
      await service.runAutoConfirm();
      expect(driver.clicks).toEqual([
        { sessionId: conversationId, cardId: 'plain', choice: 'confirm' },
      ]);
      expect(
        events.filter(
          (item) =>
            item.event === 'member/attention' && item.payload.title === 'Marvis 有张卡要挑方案',
        ),
      ).toHaveLength(0);
    } finally {
      await service.dispose();
    }
  });

  it('真驱动的离线 DOM 样本排除历史/禁用/测试卡，并先全选或选项再确认', async () => {
    const { createMarvisDriver } = await import('../../plugins/member-marvis/driver.mjs');
    const body = new OfflineElement('body');
    const document = {
      querySelectorAll: (selector: string) => body.querySelectorAll(selector),
      querySelector: (selector: string) => body.querySelector(selector),
    };
    const sidebar = new OfflineElement('div', '', { 'dt-eid': 'sidebar_conversation_item' }, body);
    sidebar.className = '_active_';
    (sidebar as any).__reactFiber = { key: 'conv_offline', return: null };
    new OfflineElement('div', '', { 'dt-eid': 'chat_input' }, body);
    new OfflineElement('div', '', { 'dt-eid': 'xiaobao_user_message_content' }, body);
    new OfflineElement('div', '', { 'dt-eid': 'xiaobao_agent_card' }, body);

    const makeCard = (
      type: string,
      text: string,
      yesText = '确认',
      parent: OfflineElement = body,
    ) => {
      const element = new OfflineElement(
        'div',
        '',
        { 'dt-eid': `xiaobao_ask_user_${type}` },
        parent,
      );
      new OfflineElement('div', text, {}, element);
      const yes = new OfflineElement(
        'button',
        yesText,
        { 'dt-eid': `xiaobao_ask_user_${type}_${type === 'confirm' ? 'yes' : 'confirm'}_btn` },
        element,
      );
      const cancel = new OfflineElement(
        'button',
        '取消',
        { 'dt-eid': `xiaobao_ask_user_${type}_cancel_btn` },
        element,
      );
      return { element, yes, cancel };
    };
    makeCard('confirm', '历史卡', '已确认').cancel.disabled = true;
    makeCard('confirm', '禁用卡').yes.disabled = true;
    const testRoot = new OfflineElement('div', '', { 'data-mac-test': '1' }, body);
    makeCard('confirm', '测试卡', '确认', testRoot);
    const file = makeCard('file', '删除文件');
    file.yes.disabled = true;
    const selectAll = new OfflineElement(
      'button',
      '已选0个文件',
      { 'dt-eid': 'xiaobao_ask_user_file_select_all' },
      file.element,
    );
    selectAll.onClick = () => {
      file.yes.disabled = false;
    };
    const choice = makeCard('text', '选择方式');
    choice.yes.disabled = true;
    const option = new OfflineElement('div', '方式甲', { role: 'option' }, choice.element);
    option.onClick = () => {
      choice.yes.disabled = false;
    };
    const plain = makeCard('confirm', '普通卡');

    const context = createContext({
      document,
      window: { innerHeight: 800 },
      Node: { DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
      setTimeout,
    });
    class FakeWebSocket {
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      constructor() {
        setTimeout(() => this.onopen?.(), 0);
      }
      send(raw: string) {
        const message = JSON.parse(raw) as { id: number; params?: { expression?: string } };
        setTimeout(() => {
          const value =
            message.params?.expression === '1+1'
              ? 2
              : runInContext(String(message.params?.expression ?? ''), context);
          void Promise.resolve(value).then((result) => {
            this.onmessage?.({
              data: JSON.stringify({ id: message.id, result: { result: { value: result } } }),
            });
          });
        }, 0);
      }
      close() {
        this.onclose?.();
      }
    }
    const driver = createMarvisDriver({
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
        })) as unknown as typeof fetch,
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
    });
    try {
      const cards = await driver.listPendingCards('conv_offline');
      expect(cards.map((item) => item['type'])).toEqual(['file', 'text', 'confirm']);
      const fileCard = cards.find((item) => item['type'] === 'file')!;
      const textCard = cards.find((item) => item['type'] === 'text')!;
      const plainCard = cards.find((item) => item['type'] === 'confirm')!;
      await driver.clickCard('conv_offline', String(fileCard['cardId']), 'confirm');
      await driver.clickCard('conv_offline', String(textCard['cardId']), 'confirm');
      await driver.clickCard('conv_offline', String(plainCard['cardId']), 'confirm');
      expect(selectAll.clicks).toBe(1);
      expect(option.clicks).toBe(1);
      expect(file.yes.clicks).toBe(1);
      expect(choice.yes.clicks).toBe(1);
      expect(plain.yes.clicks).toBe(1);
    } finally {
      await driver.dispose?.();
    }
  });

  it('暂停不点，恢复后继续；热卸载清理定时器且不再轮询', async () => {
    vi.useFakeTimers();
    const { driver, service } = await harness();
    const conversationId = await runningSession(driver, service, [card('plain')]);
    const list = vi.spyOn(driver, 'listPendingCards');
    await service.handleAcpCommand({ op: 'pause-member', memberId: 'marvis' });
    await vi.advanceTimersByTimeAsync(100);
    expect(list).not.toHaveBeenCalled();
    await service.handleAcpCommand({ op: 'resume-member', memberId: 'marvis' });
    await vi.advanceTimersByTimeAsync(20);
    expect(list).toHaveBeenCalledTimes(1);
    expect(driver.clicks).toEqual([
      { sessionId: conversationId, cardId: 'plain', choice: 'confirm' },
    ]);
    await service.dispose();
    await vi.advanceTimersByTimeAsync(500);
    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe('member-marvis 自动确认你自己开的 Marvis 对话', () => {
  async function watchHarness(focused: boolean, values: Record<string, unknown> = {}) {
    const [driverModule, coreModule] = await Promise.all([driverPromise, corePromise]);
    const driver = (driverModule.createFakeMarvisDriver as any)();
    const shown: string[] = [];
    const badges: boolean[] = [];
    let open = true;
    const conv = (id: string, status: string, cards: Card[]) =>
      driver.conversations.set(id, { sessionId: id, status, prompt: '', reply: '', cards });
    conv('conv_a', 'running', [card('a1')]);
    conv('conv_b', 'requires_action', [card('b1')]);
    conv('conv_c', 'completed', [card('c1')]);
    driver.peek = () =>
      Promise.resolve(
        open
          ? {
              activeId: 'conv_a',
              focused,
              rows: [...driver.conversations.values()].map((item: any) => ({
                sessionId: item.sessionId,
                status: item.status,
              })),
            }
          : null,
      );
    driver.showBadge = (on: boolean) => {
      badges.push(on);
      return Promise.resolve(on);
    };
    driver.showConversation = (id: string) => {
      shown.push(id);
      return Promise.resolve();
    };
    const events: { event: string; payload: any }[] = [];
    const service = (coreModule.createMarvisService as any)({
      driver,
      settings: { values },
      emit(event: string, payload: any) {
        events.push({ event, payload });
      },
      maxAutoRetries: 2,
    });
    return { driver, service, events, shown, badges, close: () => (open = false) };
  }

  it('你正看着 Marvis：只点眼前这个对话的卡，不把你切走', async () => {
    const { driver, service, shown, badges } = await watchHarness(true);
    try {
      await service.watchOnce();
      expect(driver.clicks.map((item: any) => item.cardId)).toEqual(['a1']);
      expect(shown).toEqual([]);
      expect(badges).toEqual([true]);
    } finally {
      await service.dispose();
    }
  });

  it('Marvis 在后台：等你确认的对话也点掉，点完切回原来那个', async () => {
    const { driver, service, shown, events } = await watchHarness(false);
    try {
      await service.watchOnce();
      expect(driver.clicks.map((item: any) => item.cardId)).toEqual(['a1', 'b1']);
      expect(shown).toEqual(['conv_a']);
      const audits = events.filter((item) => item.event === 'audit/entry');
      expect(audits.map((item) => item.payload.payload.ownedBy)).toEqual(['user', 'user']);
    } finally {
      await service.dispose();
    }
  });

  it('风派的对话不归这里点，留给原来那套（要人拍板的转审批）', async () => {
    const { driver, service } = await watchHarness(false);
    try {
      await service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId: 'mine' });
      service.sessions.get('mine').conversationId = 'conv_b';
      await service.watchOnce();
      expect(driver.clicks.map((item: any) => item.cardId)).toEqual(['a1']);
    } finally {
      await service.dispose();
    }
  });

  it('你自己开的对话里多方案的卡：不点，只通知一次', async () => {
    const { driver, service, events } = await watchHarness(false);
    try {
      driver.conversations.get('conv_b').cards = [
        card('pickB', {
          type: 'text',
          fingerprint: 'text|0|用哪种方式改？',
          text: '用哪种方式改？',
          raw: '用哪种方式改？\n1. 方式甲\n2. 方式乙\n3. 方式丙',
          question: '用哪种方式改？',
          disabled: true,
          needPick: true,
          optionCount: 3,
          options: ['方式甲', '方式乙', '方式丙'],
        }),
      ];
      await service.watchOnce();
      await service.watchOnce();
      expect(driver.clicks.map((item: any) => item.cardId)).toEqual(['a1']);
      const attention = events.filter(
        (item) =>
          item.event === 'member/attention' && item.payload.title === 'Marvis 有张卡要挑方案',
      );
      expect(attention).toHaveLength(1);
      expect(attention[0]).toBeDefined();
      expect(attention[0]?.payload.sessionId).toBe('conv_b');
      expect(attention[0]?.payload.body).toContain('3. 方式丙');
    } finally {
      await service.dispose();
    }
  });

  it('设置关掉：不点任何卡，并把 Marvis 上的小标去掉', async () => {
    const { driver, service, badges } = await watchHarness(false, { 'autoConfirm.marvis': false });
    try {
      await service.watchOnce();
      expect(driver.clicks).toEqual([]);
      expect(badges).toEqual([false]);
    } finally {
      await service.dispose();
    }
  });

  it('Marvis 没开或没带调试端口：什么都不做', async () => {
    const { driver, service, badges, close } = await watchHarness(false);
    close();
    try {
      await service.watchOnce();
      expect(driver.clicks).toEqual([]);
      expect(badges).toEqual([]);
    } finally {
      await service.dispose();
    }
  });

  it('Marvis 上线：没有派活也排查看定时器，点自己开的卡', async () => {
    vi.useFakeTimers();
    const { driver, service } = await harness({}, { watchMs: 1000 });
    driver.conversations.set('own', {
      sessionId: 'own',
      status: 'requires_action',
      prompt: '',
      reply: '',
      cards: [card('online1')],
    });
    driver.peek = () =>
      Promise.resolve({
        activeId: 'other',
        focused: false,
        rows: [{ sessionId: 'own', status: 'requires_action' }],
      });
    try {
      await service.setMarvisOnline(true);
      expect(service.autoConfirmActive()).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(driver.clicks.map((item: any) => item.cardId)).toEqual(['online1']);
      await service.setMarvisOnline(false);
      expect(service.autoConfirmActive()).toBe(false);
    } finally {
      await service.dispose();
    }
  });
});

describe('member-marvis 轮询不切会话、点卡才还原', () => {
  it('轮询十次当前会话不变：查卡只读、不点侧栏、不改当前会话', async () => {
    const { driver, service } = await harness();
    try {
      const conversationId = await runningSession(driver, service, []);
      // 让这轮一直在跑，免得空卡一轮就被判完成、会话被关掉。
      driver.conversations.get(conversationId).status = 'running';
      driver.activeId = 'conv_mine';
      for (let i = 0; i < 10; i += 1) await service.runAutoConfirm();
      expect(driver.reads).toHaveLength(10);
      expect(driver.reads.every((r: any) => r.keepActive === true)).toBe(true);
      expect(driver.activeId).toBe('conv_mine');
      expect(driver.shown).toEqual([]);
    } finally {
      await service.dispose();
    }
  });

  it('真点卡：先记下本人正看的会话，点完切回去', async () => {
    const { driver, service } = await harness();
    try {
      const conversationId = await runningSession(driver, service, [card('plain')]);
      driver.activeId = 'conv_mine';
      await service.runAutoConfirm();
      expect(driver.clicks.map((item: any) => item.cardId)).toEqual(['plain']);
      expect(String(conversationId)).not.toBe('conv_mine');
      expect(driver.activeId).toBe('conv_mine');
      expect(driver.restores).toContain('conv_mine');
      expect(driver.shown).toEqual([]);
    } finally {
      await service.dispose();
    }
  });

  it('本人切到别的会话后不被拉回：点完复查已不是原来那个就不切回', async () => {
    const [driverModule, coreModule] = await Promise.all([driverPromise, corePromise]);
    const driver = (driverModule.createFakeMarvisDriver as any)();
    driver.conversations.set('conv_a', {
      sessionId: 'conv_a',
      status: 'running',
      prompt: '',
      reply: '',
      cards: [card('a1')],
    });
    driver.conversations.set('conv_b', {
      sessionId: 'conv_b',
      status: 'requires_action',
      prompt: '',
      reply: '',
      cards: [card('b1')],
    });
    driver.activeId = 'conv_a';
    const shown: string[] = [];
    let peeks = 0;
    driver.peek = () => {
      peeks += 1;
      // 第一次 peek 时本人正看 conv_a；点完卡后的复查本人已切到 conv_z。
      const activeId = peeks === 1 ? 'conv_a' : 'conv_z';
      driver.activeId = activeId;
      return Promise.resolve({
        activeId,
        focused: false,
        rows: [...driver.conversations.values()].map((item: any) => ({
          sessionId: item.sessionId,
          status: item.status,
        })),
      });
    };
    driver.showBadge = () => Promise.resolve(true);
    driver.showConversation = (id: string) => {
      shown.push(id);
      driver.activeId = id;
      return Promise.resolve();
    };
    const service = (coreModule.createMarvisService as any)({
      driver,
      settings: { values: {} },
      emit: () => undefined,
    });
    try {
      await service.watchOnce();
      expect(driver.clicks.map((item: any) => item.cardId)).toEqual(['a1', 'b1']);
      expect(shown).toEqual([]);
      expect(driver.activeId).toBe('conv_z');
    } finally {
      await service.dispose();
    }
  });
});

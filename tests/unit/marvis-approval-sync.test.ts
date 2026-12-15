/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
// 覆盖：plugins/member-marvis、plugins/approvals
/**
 * Marvis 待确认卡和风侧审批卡同步：本人直接在 Marvis 里点掉了卡，风这边跟着撤回；
 * 同一编号的卡再入队保持幂等，不重复记审计、不重复提醒。
 * 只用假驱动和真审批插件的事件总线，不起 Marvis。
 */
import { describe, expect, it } from 'vitest';
import { createApprovalState, enqueueCard, withdrawCard } from '../../plugins/approvals/state.mjs';

const driverPromise = import('../../plugins/member-marvis/fake-driver.mjs');
const corePromise = import('../../plugins/member-marvis/index.mjs');
const approvalsServer = (await import('../../plugins/approvals/server/index.mjs')) as unknown as {
  default: (ctx: unknown) => Promise<void>;
};

type Payload = Record<string, any>;

/** 要本人挑方案的卡：自动确认不碰，只转审批卡。 */
function choiceCard(cardId: string): Payload {
  return {
    cardId,
    fingerprint: `text|0|${cardId}`,
    type: 'text',
    text: `选一个方式 ${cardId}`,
    raw: `选一个方式 ${cardId}`,
    needPick: true,
    options: ['方式甲', '方式乙'],
  };
}

/** Marvis 服务和真审批插件接在同一条事件总线上。 */
async function harness() {
  const [driverModule, coreModule] = await Promise.all([driverPromise, corePromise]);
  const emitted: { event: string; payload: Payload }[] = [];
  const listeners = new Map<string, Set<(payload: Payload) => void>>();
  const bus = {
    'approvals:store': {
      load: () => ({ cards: [], plans: [] }),
      putCard: () => true,
      putPlan: () => true,
    },
    on(event: string, listener: (payload: Payload) => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
    emit(event: string, payload: Payload) {
      emitted.push({ event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  await approvalsServer.default(bus);
  const driver = (driverModule.createFakeMarvisDriver as any)();
  const service = (coreModule.createMarvisService as any)({
    driver,
    settings: { values: {} },
    emit: (event: string, payload: Payload) => bus.emit(event, payload),
    autoConfirmMs: 60_000,
  });
  const lastQueue = (sessionId: string): Payload[] => {
    const states = emitted.filter(
      (item) => item.event === 'approvals/state' && item.payload['state']?.sessionId === sessionId,
    );
    return (states.at(-1)?.payload['state']?.queue ?? []) as Payload[];
  };
  return {
    bus,
    driver,
    service,
    emitted,
    lastQueue,
    handledReason: coreModule.MARVIS_HANDLED_IN_APP_REASON,
  };
}

const fullCard = {
  approvalId: 'marvis-approval-s1-c1',
  taskId: 't1',
  source: 'member',
  type: 'marvis_confirm',
  category: 'marvis',
  command: 'Marvis 确认卡片：选一个',
  paths: [],
  workCopy: 's1',
  reversible: true,
  why: 'Marvis 有一张等确认的卡片',
  ifNot: '不点这张卡，Marvis 会一直等在界面上',
  alternative: '到 Marvis 界面自己点确认或取消',
};

async function runningSession(driver: any, service: any, cards: Payload[]) {
  await service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId: 'mine' });
  const created = await driver.createConversation('offline');
  driver.conversations.get(created.sessionId).cards = cards;
  service.sessions.get('mine').conversationId = created.sessionId;
  return created.sessionId as string;
}

describe('Marvis 里点掉的卡，风侧审批卡同步撤回', () => {
  it('卡从待确认列表消失：撤回审批卡并注明已在 Marvis 中处理', async () => {
    const { driver, service, emitted, lastQueue, handledReason } = await harness();
    try {
      const conversationId = await runningSession(driver, service, [choiceCard('pick-1')]);
      await service.runAutoConfirm();
      expect(service.approvals.size).toBe(1);
      expect(lastQueue('mine').map((item) => item['status'])).toEqual(['pending']);

      // 本人直接在 Marvis 里挑了方案：这张卡不在待确认列表里了，连着两轮都没看到才撤。
      driver.conversations.get(conversationId).cards = [];
      await service.runAutoConfirm();
      expect(service.approvals.size).toBe(1);
      await service.runAutoConfirm();

      expect(service.approvals.size).toBe(0);
      const withdraw = emitted.find(
        (item) => item.event === 'approvals/command' && item.payload['op'] === 'withdraw',
      );
      expect(withdraw?.payload['reason']).toBe(handledReason);
      expect(handledReason).toBe('已在 Marvis 中处理');
      const queue = lastQueue('mine');
      expect(queue.map((item) => [item['status'], item['reason']])).toEqual([
        ['withdrawn', '已在 Marvis 中处理'],
      ]);
      // 风这边一张卡都不点。
      expect(driver.clicks).toHaveLength(0);
    } finally {
      await service.dispose();
    }
  });

  it('一轮读出 0 张（还没渲染完）下一轮卡又在：不撤回、不重开、不再提醒本人', async () => {
    const { driver, service, emitted } = await harness();
    try {
      const conversationId = await runningSession(driver, service, [choiceCard('pick-1')]);
      await service.runAutoConfirm();
      expect(service.approvals.size).toBe(1);
      const noticesBefore = emitted.filter((item) => item.event === 'dispatch/notice').length;
      driver.conversations.get(conversationId).cards = [];
      await service.runAutoConfirm();
      driver.conversations.get(conversationId).cards = [choiceCard('pick-1')];
      await service.runAutoConfirm();
      expect(service.approvals.size).toBe(1);
      expect(
        emitted.filter(
          (item) => item.event === 'approvals/command' && item.payload['op'] === 'withdraw',
        ),
      ).toHaveLength(0);
      expect(emitted.filter((item) => item.event === 'dispatch/notice').length).toBe(noticesBefore);
    } finally {
      await service.dispose();
    }
  });

  it('卡还在列表里就不撤；正在定的那张也不撤', async () => {
    const { driver, service, emitted } = await harness();
    try {
      await runningSession(driver, service, [choiceCard('pick-2')]);
      await service.runAutoConfirm();
      await service.runAutoConfirm();
      expect(service.approvals.size).toBe(1);
      expect(
        emitted.some(
          (item) => item.event === 'approvals/command' && item.payload['op'] === 'withdraw',
        ),
      ).toBe(false);
    } finally {
      await service.dispose();
    }
  });
});

describe('同一编号的卡再入队保持幂等', () => {
  it('轮询看到同一张卡、这一轮收尾又列出它：只入队一次，审计和提醒各一条', async () => {
    const { driver, service, emitted } = await harness();
    try {
      await runningSession(driver, service, [choiceCard('pick-3')]);
      await service.runAutoConfirm();
      await service.runAutoConfirm();
      // 直接再入队一次同号的卡（收尾时 listPendingCards 又列出它）。
      const again = await service.enqueueCards(service.sessions.get('mine'), [
        choiceCard('pick-3'),
      ]);
      expect(again).toHaveLength(1);

      const enqueues = emitted.filter(
        (item) => item.event === 'approvals/command' && item.payload['op'] === 'enqueue',
      );
      expect(enqueues).toHaveLength(1);
      const commandAudits = emitted.filter(
        (item) => item.event === 'audit/entry' && item.payload['kind'] === 'command',
      );
      expect(commandAudits).toHaveLength(1);
      const reminders = emitted.filter(
        (item) =>
          item.event === 'approvals/notice' && String(item.payload['message']).includes('审批卡'),
      );
      expect(reminders).toHaveLength(1);
    } finally {
      await service.dispose();
    }
  });

  it('审批插件那头：同号卡再发 enqueue 不重复记审计、不重复提醒', async () => {
    const { emitted, bus } = await harness();
    bus.emit('approvals/command', { op: 'enqueue', sessionId: 's1', card: fullCard });
    bus.emit('approvals/command', { op: 'enqueue', sessionId: 's1', card: fullCard });
    const commandAudits = emitted.filter(
      (item) => item.event === 'audit/entry' && item.payload['kind'] === 'command',
    );
    expect(commandAudits).toHaveLength(1);
    const reminders = emitted.filter((item) => item.event === 'approvals/notice');
    expect(reminders).toHaveLength(1);
    const states = emitted.filter(
      (item) => item.event === 'approvals/state' && item.payload['state']?.sessionId === 's1',
    );
    const queue = (states.at(-1)?.payload['state']?.queue ?? []) as Payload[];
    expect(queue).toHaveLength(1);
    // 不当成同类合并：没多出一条合并记录。
    expect(queue[0]?.['merged'] ?? 1).toBe(1);

    // 状态函数本身也标 duplicate，队里只有一张。
    const state = createApprovalState('s1');
    expect(enqueueCard(state, fullCard).merged).toBe(false);
    expect(enqueueCard(state, fullCard).duplicate).toBe(true);
    expect(state.queue).toHaveLength(1);
  });

  it('撤回过的同号卡又冒出来：重新打开成待批，不另起一张', () => {
    const state = createApprovalState('s1');
    const card = { ...fullCard, approvalId: 'ap-1' };
    enqueueCard(state, card);
    expect(withdrawCard(state, 'ap-1', '已在 Marvis 中处理')?.status).toBe('withdrawn');
    const again = enqueueCard(state, card);
    expect(again.reopened).toBe(true);
    expect(state.queue).toHaveLength(1);
    expect(state.queue[0]?.status).toBe('pending');
    expect(state.queue[0]?.reason).toBeUndefined();
  });
});

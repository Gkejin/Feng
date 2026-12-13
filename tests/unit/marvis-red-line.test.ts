/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */
import { describe, expect, it } from 'vitest';

const driverPromise = import('../../plugins/member-marvis/fake-driver.mjs');
const corePromise = import('../../plugins/member-marvis/index.mjs');

type Card = Record<string, any>;
interface Emitted {
  event: string;
  payload: any;
}

function card(cardId: string, raw: string, extra: Card = {}): Card {
  return {
    cardId,
    fingerprint: `confirm|0|${cardId}`,
    type: 'confirm',
    text: raw,
    raw,
    question: raw,
    options: ['确认', '取消'],
    ...extra,
  };
}

async function harness() {
  const [driverModule, coreModule] = await Promise.all([driverPromise, corePromise]);
  const driver = (driverModule.createFakeMarvisDriver as any)();
  const events: Emitted[] = [];
  const service = (coreModule.createMarvisService as any)({
    driver,
    settings: { values: {} },
    emit(event: string, payload: any) {
      events.push({ event, payload });
    },
    autoConfirmMs: 20,
    maxAutoRetries: 2,
    maxConnectRetries: 2,
  });
  return { driver, service, events };
}

async function runningSession(driver: any, service: any, cards: Card[]): Promise<string> {
  await service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId: 'mine' });
  const created = await driver.createConversation('offline');
  driver.conversations.get(created.sessionId).cards = cards;
  service.sessions.get('mine').conversationId = created.sessionId;
  return created.sessionId as string;
}

function enqueued(events: Emitted[]) {
  return events.filter(
    (item) => item.event === 'approvals/command' && item.payload.op === 'enqueue',
  );
}

function attention(events: Emitted[]) {
  return events.filter((item) => item.event === 'member/attention');
}

const RED_LINE_CASES: { raw: string; category: string }[] = [
  { raw: '要删除 build 目录下的全部文件吗？', category: '删除文件或数据' },
  { raw: '要用 winget 安装这个包到本机吗？', category: '安装或卸载软件' },
  { raw: '这张订单要现在下单支付吗？', category: '付款或下单' },
  { raw: '要把这份结论发送邮件给客户吗？', category: '发邮件或发消息' },
];

describe('member-marvis 红线卡：不自动点，转审批卡等本人批准', () => {
  for (const item of RED_LINE_CASES) {
    it(`「${item.category}」的卡不点，转一张审批卡并通知本人`, async () => {
      const { driver, service, events } = await harness();
      try {
        await runningSession(driver, service, [card('red', item.raw)]);
        await service.runAutoConfirm();
        expect(driver.clicks).toEqual([]);
        const queue = enqueued(events);
        expect(queue).toHaveLength(1);
        expect(String(queue[0]?.payload.card.command)).toContain(`碰红线：${item.category}`);
        expect(String(queue[0]?.payload.card.cardText)).toContain(item.raw);
        const notify = attention(events);
        expect(notify).toHaveLength(1);
        const body = String(notify[0]?.payload.body);
        expect(body.split('\n')[0]).toBe(`碰红线：${item.category}`);
        expect(body).toContain(item.raw);
        // 同一张卡轮询多轮也只转一张审批卡，始终不点。
        await service.runAutoConfirm();
        await service.runAutoConfirm();
        expect(enqueued(events)).toHaveLength(1);
        expect(attention(events)).toHaveLength(1);
        expect(driver.clicks).toEqual([]);
        expect(service.approvals.size).toBe(1);
      } finally {
        await service.dispose();
      }
    });
  }

  it('不碰红线的卡照旧自动点，不进审批队列', async () => {
    const { driver, service, events } = await harness();
    try {
      const conversationId = await runningSession(driver, service, [
        card('config', '要读取 config.json 里的超时设置吗？'),
        card('web', '要在浏览器里打开网页吗？'),
      ]);
      await service.runAutoConfirm();
      expect(driver.clicks).toEqual([
        { sessionId: conversationId, cardId: 'config', choice: 'confirm' },
        { sessionId: conversationId, cardId: 'web', choice: 'confirm' },
      ]);
      expect(enqueued(events)).toHaveLength(0);
      expect(attention(events)).toHaveLength(0);
    } finally {
      await service.dispose();
    }
  });

  it('近似英文词不误拦：delivery 地址、payload 字段照点', async () => {
    const { driver, service, events } = await harness();
    try {
      const conversationId = await runningSession(driver, service, [
        card('delivery', '把发货地址 delivery 改成公司地址吗？'),
        card('payload', '要改 payload 字段的名字吗？'),
      ]);
      await service.runAutoConfirm();
      expect(driver.clicks).toEqual([
        { sessionId: conversationId, cardId: 'delivery', choice: 'confirm' },
        { sessionId: conversationId, cardId: 'payload', choice: 'confirm' },
      ]);
      expect(enqueued(events)).toHaveLength(0);
    } finally {
      await service.dispose();
    }
  });

  it('批准后点这张卡', async () => {
    const { driver, service, events } = await harness();
    try {
      const conversationId = await runningSession(driver, service, [
        card('red', '要清空日志目录里的旧文件吗？'),
      ]);
      await service.runAutoConfirm();
      expect(driver.clicks).toEqual([]);
      const approvalId = String(enqueued(events)[0]?.payload.card.approvalId);
      const result = await service.handleApprovalDecision({
        approvalId,
        allowed: true,
        taskId: 'mine',
      });
      expect(result.handled).toBe(true);
      expect(driver.clicks).toEqual([
        { sessionId: conversationId, cardId: 'red', choice: 'confirm' },
      ]);
    } finally {
      await service.dispose();
    }
  });

  it('拒绝后不点这张卡', async () => {
    const { driver, service, events } = await harness();
    try {
      await runningSession(driver, service, [card('red', '要卸载这个软件吗？')]);
      await service.runAutoConfirm();
      const approvalId = String(enqueued(events)[0]?.payload.card.approvalId);
      const result = await service.handleApprovalDecision({
        approvalId,
        allowed: false,
        taskId: 'mine',
      });
      expect(result.handled).toBe(true);
      expect(result.choice).toBe('cancel');
      expect(driver.clicks).toEqual([]);
      expect(service.approvals.has(approvalId)).toBe(false);
    } finally {
      await service.dispose();
    }
  });
});

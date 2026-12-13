/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */
import { afterEach, describe, expect, it } from 'vitest';
import { sessionExitInfo } from '../../plugins/dispatch/state.mjs';

const driverPromise = import('../../plugins/member-marvis/fake-driver.mjs');
const corePromise = import('../../plugins/member-marvis/index.mjs');

async function harness() {
  const [driverModule, coreModule] = await Promise.all([driverPromise, corePromise]);
  const driver = (driverModule.createFakeMarvisDriver as any)();
  const events: { event: string; payload: any }[] = [];
  const service = (coreModule.createMarvisService as any)({
    driver,
    settings: { values: {} },
    emit(event: string, payload: any) {
      events.push({ event, payload });
    },
    // 定时器放到很久以后：用例自己调 runAutoConfirm，查看循环不抢拍。
    autoConfirmMs: 60_000,
    pollMs: 5,
    pollAttempts: 400,
  });
  const closedReasons = () =>
    events
      .filter((item) => item.event === 'acp/state' && item.payload.status === 'closed')
      .map((item) => String(item.payload.state?.reason ?? ''));
  return { driver, service, events, closedReasons };
}

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('等不到预期的事件');
}

afterEach(() => {
  // 用例自己 dispose；这里只兜底，不让定时器留到下一个用例。
});

describe('Marvis 收口带原因', () => {
  it('等回答期间查看循环即使看到 completed 也不发 closed，回答的 member/update 一定在 closed 之前', async () => {
    const { driver, service, events, closedReasons } = await harness();
    try {
      await service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId: 'mine' });
      const created = await driver.createConversation('普通题目');
      // 先标在跑：prompt 还在等回答，这一轮没完。
      driver.conversations.get(created.sessionId).status = 'running';
      service.sessions.get('mine').conversationId = created.sessionId;

      const prompting = service.handleAcpCommand({
        op: 'prompt',
        memberId: 'marvis',
        sessionId: 'mine',
        text: '普通题目',
      });
      // 题目已经交到 Marvis 手上、prompt 正在等回答：会话上带着 prompting 记号。
      await waitFor(() => {
        const session = service.sessions.get('mine');
        return session?.prompting === true && typeof session.sentAt === 'number';
      });

      // Marvis 已经写完回答：查看循环这一拍看到 completed，但这一轮还在 prompt() 里等，
      // 不许替它发 closed，否则回答后到却没人要。
      driver.conversations.get(created.sessionId).status = 'completed';
      await service.runAutoConfirm();
      expect(
        events.filter((item) => item.event === 'acp/state' && item.payload.status === 'closed'),
      ).toHaveLength(0);

      const answer = await prompting;
      expect(String(answer.reply)).toContain('普通题目');
      const updateIndex = events.findIndex((item) => item.event === 'member/update');
      const closedIndex = events.findIndex(
        (item) => item.event === 'acp/state' && item.payload.status === 'closed',
      );
      expect(updateIndex).toBeGreaterThanOrEqual(0);
      expect(closedIndex).toBeGreaterThan(updateIndex);
      expect(closedReasons()[0]).toContain('回答已交回');
    } finally {
      await service.dispose();
    }
  });

  it('五处收口各带一句原因：跑完、出错、查看循环、审批卡批完、插件卸载', async () => {
    const { driver, service, closedReasons } = await harness();
    try {
      // 1 正常跑完
      await service.handleAcpCommand({
        op: 'prompt',
        memberId: 'marvis',
        sessionId: 'a',
        text: '普通题目',
      });
      expect(closedReasons()[0]).toContain('回答已交回');

      // 2 这一轮出错
      const createConversation = driver.createConversation;
      driver.createConversation = () => Promise.reject(new Error('Marvis 没开'));
      await expect(
        service.handleAcpCommand({
          op: 'prompt',
          memberId: 'marvis',
          sessionId: 'b',
          text: '普通题目',
        }),
      ).rejects.toThrow('Marvis 没开');
      driver.createConversation = createConversation;
      expect(closedReasons()[1]).toContain('这一轮出错收口');
      expect(closedReasons()[1]).toContain('Marvis 没开');

      // 3 查看循环判完
      await service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId: 'c' });
      const watched = await driver.createConversation('普通题目');
      driver.conversations.get(watched.sessionId).status = 'completed';
      service.sessions.get('c').conversationId = watched.sessionId;
      await service.runAutoConfirm();
      expect(closedReasons()[2]).toContain('查看循环判完');

      // 4 最后一张审批卡批完
      const asked = await service.handleAcpCommand({
        op: 'prompt',
        memberId: 'marvis',
        sessionId: 'd',
        text: '确认-批准',
      });
      expect(asked.approvalCards).toHaveLength(1);
      await service.handleApprovalDecision({
        approvalId: asked.approvalCards[0].approvalId,
        allowed: true,
        taskId: 't-reason',
      });
      expect(closedReasons()[3]).toContain('最后一张审批卡已批完');

      // 5 插件卸载
      await service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId: 'e' });
      await service.dispose();
      expect(closedReasons()[4]).toContain('插件卸载');
    } finally {
      await service.dispose().catch(() => undefined);
    }
  });

  it('派活收到带 reason 的 closed，把原因记进失联说明', () => {
    const info = sessionExitInfo({
      type: 'acp/state',
      pluginId: 'member-marvis',
      memberId: 'marvis',
      sessionId: 'mine',
      status: 'closed',
      state: {
        sessionId: 'mine',
        round: 1,
        conversationId: 'conv-1',
        conversation: [{ role: 'agent', text: '回答原文' }],
        reason: '自动确认查看循环判完，会话收口',
      },
    });
    expect(info.reason).toBe('自动确认查看循环判完，会话收口');
    expect(info.tail).toContain('回答原文');
    // 没带 reason 的照旧按会话进程退出记。
    const plain = sessionExitInfo({
      type: 'acp/state',
      status: 'closed',
      state: { sessionId: 'x', round: 0, conversation: [] },
    });
    expect(plain.reason).toBe('会话进程退出');
  });
});

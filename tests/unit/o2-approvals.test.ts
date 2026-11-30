import { describe, expect, it } from 'vitest';

const { approveCard, createApprovalState, enqueueCard, rejectCard, withdrawCard } =
  await import('../../plugins/approvals/state.mjs');
const approvalsServer = (await import('../../plugins/approvals/server/index.mjs')) as unknown as {
  default: (ctx: unknown) => Promise<void>;
};

/** O2：成员权限请求的卡一张对一张、只批一次、能撤回；右栏能一次拿到全部会话的队列。 */

const memberCard = {
  taskId: 'c1',
  command: 'rm -rf build',
  paths: ['C:\\work\\copy\\build'],
  workCopy: 'C:\\work\\copy',
  reversible: false,
  why: 'Claude Code要删除：删除旧的构建目录',
  ifNot: '不批准就不做这一步。',
  alternative: '先不批准，在理由里写下你想要的做法。',
  category: 'delete',
  merge: false,
  memberId: 'claude',
  conversationId: 'c1',
  toolCallId: 'call-1',
  title: '删除旧的构建目录',
  toolKind: 'delete',
};

describe('O2 成员权限请求的审批卡', () => {
  it('不合并：同类的两次请求各一张卡，来源信息原样带着', () => {
    const state = createApprovalState('c1~claude');
    enqueueCard(state, { ...memberCard, approvalId: 'ap-1' });
    const second = enqueueCard(state, {
      ...memberCard,
      approvalId: 'ap-2',
      toolCallId: 'call-2',
      command: 'rm -rf dist',
    });
    expect(second.merged).toBe(false);
    expect(state.queue.map((card) => card.command)).toEqual(['rm -rf build', 'rm -rf dist']);
    expect(state.queue[0]).toMatchObject({
      memberId: 'claude',
      conversationId: 'c1',
      toolCallId: 'call-1',
      title: '删除旧的构建目录',
      toolKind: 'delete',
    });
    expect(state.queue[0]).not.toHaveProperty('merge');
  });

  it('只能批一次：批过再拒不改判；撤回只撤待批的', () => {
    const state = createApprovalState('c1~claude');
    enqueueCard(state, { ...memberCard, approvalId: 'ap-1' });
    enqueueCard(state, { ...memberCard, approvalId: 'ap-2', toolCallId: 'call-2' });
    expect(approveCard(state, 'ap-1')?.status).toBe('approved');
    expect(rejectCard(state, 'ap-1', '反悔')).toBeNull();
    expect(withdrawCard(state, 'ap-1', '本轮结束')).toBeNull();
    expect(withdrawCard(state, 'ap-2', '本轮结束')).toMatchObject({
      status: 'withdrawn',
      reason: '本轮结束',
    });
    expect(approveCard(state, 'ap-2')).toBeNull();
  });
});

describe('O2 审批服务', () => {
  it('快照把每个会话的队列各发一份；撤回留审计、发新状态', async () => {
    const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
    const emitted: { type: string; payload: Record<string, unknown> }[] = [];
    const ctx = {
      on(event: string, listener: (payload: Record<string, unknown>) => void) {
        const set = listeners.get(event) ?? new Set();
        set.add(listener);
        listeners.set(event, set);
        return () => set.delete(listener);
      },
      emit(event: string, payload: Record<string, unknown>) {
        emitted.push({ type: event, payload });
        for (const listener of [...(listeners.get(event) ?? [])]) {
          listener(payload);
        }
      },
      effect(callback: () => (() => void) | void) {
        const dispose = callback();
        return typeof dispose === 'function' ? dispose : () => undefined;
      },
    };
    await approvalsServer.default(ctx);
    ctx.emit('approvals/command', {
      op: 'enqueue',
      sessionId: 'c1~claude',
      card: { ...memberCard, approvalId: 'ap-1' },
    });
    ctx.emit('approvals/command', {
      op: 'enqueue',
      sessionId: 'c2~codex',
      card: { ...memberCard, approvalId: 'ap-2', toolCallId: 'call-9' },
    });
    const before = emitted.length;
    ctx.emit('approvals/command', { op: 'snapshot' });
    const snapshot = emitted
      .slice(before)
      .filter((event) => event.type === 'approvals/state')
      .map((event) => (event.payload['state'] as { sessionId: string }).sessionId);
    expect(snapshot).toEqual(['idle', 'c1~claude', 'c2~codex']);

    ctx.emit('approvals/command', {
      op: 'withdraw',
      sessionId: 'c1~claude',
      approvalId: 'ap-1',
      reason: '已停止这一轮',
    });
    const audit = emitted.filter((event) => event.type === 'audit/entry').at(-1)?.payload;
    expect(audit).toMatchObject({ approvalId: 'ap-1', kind: 'approval', actor: 'acp-driver' });
    const latest = emitted.filter((event) => event.type === 'approvals/state').at(-1)?.payload;
    const queue = (latest?.['state'] as { queue: { approvalId: string; status: string }[] }).queue;
    expect(queue.find((card) => card.approvalId === 'ap-1')?.status).toBe('withdrawn');
  });
});

/** 审批的一次性：批过、拒过、执行过都不再记第二次决定；写库失败不挡状态推送。 */
import { describe, expect, it } from 'vitest';
import {
  approveCard,
  checkBeforeExecute,
  createApprovalState,
  enqueueCard,
  rejectCard,
} from '../../plugins/approvals/state.mjs';

const approvalsServer = (await import('../../plugins/approvals/server/index.mjs')) as unknown as {
  default: (ctx: unknown) => Promise<void>;
};

const card = {
  taskId: 'c1',
  command: 'rm old.log',
  paths: ['C:\\work\\old.log'],
  workCopy: 'C:\\work',
  reversible: false,
  why: '成员要删除 old.log',
  ifNot: '不批准就不做这一步。',
  alternative: '先不批准，在理由里写下你想要的做法。',
  category: 'delete',
  merge: false,
  memberId: 'claude',
  conversationId: 'c1',
  title: '删除 old.log',
  toolKind: 'delete',
  toolCallId: 't1',
};

type Payload = Record<string, unknown>;

describe('审批只认第一次', () => {
  it('同一张卡批准两次、拒两次、先批后拒都只记一条决定', () => {
    const state = createApprovalState();
    enqueueCard(state, { ...card, approvalId: 'ap-yes' });
    expect(approveCard(state, 'ap-yes', '好')?.status).toBe('approved');
    expect(approveCard(state, 'ap-yes', '又批一次')).toBeNull();
    expect(rejectCard(state, 'ap-yes', '改主意')).toBeNull();
    expect(state.queue[0]?.status).toBe('approved');
    expect(state.decisions).toHaveLength(1);
    expect(state.decisions[0]).toMatchObject({ approvalId: 'ap-yes', allowed: true, reason: '好' });

    const no = createApprovalState();
    enqueueCard(no, { ...card, approvalId: 'ap-no' });
    expect(rejectCard(no, 'ap-no', '不行')?.status).toBe('rejected');
    expect(rejectCard(no, 'ap-no', '还不行')).toBeNull();
    expect(no.decisions).toHaveLength(1);
    expect(no.decisions[0]).toMatchObject({ approvalId: 'ap-no', allowed: false, reason: '不行' });
  });

  it('执行过的卡再执行不放行，也不再记决定', () => {
    const state = createApprovalState();
    enqueueCard(state, { ...card, approvalId: 'ap-exec' });
    expect(approveCard(state, 'ap-exec')).not.toBeNull();
    const request = { command: card.command, paths: card.paths, workCopy: card.workCopy };
    const first = checkBeforeExecute(state, 'ap-exec', request);
    expect(first?.allowed).toBe(true);
    expect(first?.card?.status).toBe('executed');
    expect(checkBeforeExecute(state, 'ap-exec', request)).toBeNull();
    expect(state.decisions).toHaveLength(2);
  });

  it('落盘失败发提醒，状态照样推送', async () => {
    const emitted: { event: string; payload: Payload }[] = [];
    const listeners = new Map<string, Set<(payload: Payload) => void>>();
    const ctx = {
      'approvals:store': {
        load: () => ({ cards: [], plans: [] }),
        putCard: () => {
          throw new Error('磁盘满了');
        },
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
      card: { ...card, approvalId: 'ap-save' },
    });

    const states = emitted.filter((item) => item.event === 'approvals/state');
    const last = states.at(-1)?.payload['state'] as { queue: Payload[] } | undefined;
    expect(last?.queue.map((item) => [item['approvalId'], item['status']])).toEqual([
      ['ap-save', 'pending'],
    ]);
    const notices = emitted.filter((item) => item.event === 'approvals/notice');
    expect(notices.length).toBeGreaterThan(0);
    expect(String(notices.at(-1)?.payload['message'])).toContain('写库失败');
  });
});

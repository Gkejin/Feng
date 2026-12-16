// 计划卡「不做了」（走查 99 计划卡三条路）：记成退回、另标 dropped，决定事件带 dropped 让群服务不叫成员重拆；批过的不能再放下。
import { describe, expect, it } from 'vitest';
import {
  approvePlan,
  createApprovalState,
  dropPlan,
  enqueuePlan,
  revisePlan,
} from '../../plugins/approvals/state.mjs';

describe('计划卡不做了', () => {
  it('记成退回并标 dropped，记一条没批的决定', () => {
    const state = createApprovalState();
    const plan = enqueuePlan(state, { id: 'p1', taskId: 's-1', steps: ['改标题'] });
    const dropped = dropPlan(state, plan.id, '先不做');
    expect(dropped).toMatchObject({ revised: true, dropped: true, reason: '先不做' });
    expect(state.decisions.at(-1)).toEqual({ approvalId: 'p1', allowed: false, reason: '先不做' });
  });

  it('接着改只记退回，不标 dropped', () => {
    const state = createApprovalState();
    enqueuePlan(state, { id: 'p1', taskId: 's-1' });
    expect(revisePlan(state, 'p1', '换个顺序')?.dropped).toBeUndefined();
  });

  it('批过的计划放不下', () => {
    const state = createApprovalState();
    enqueuePlan(state, { id: 'p1', taskId: 's-1' });
    approvePlan(state, 'p1');
    expect(dropPlan(state, 'p1')).toBeNull();
  });
});

describe('审批服务转出的决定', () => {
  it('不做了的决定带 dropped', async () => {
    const approvalsServer =
      (await import('../../plugins/approvals/server/index.mjs')) as unknown as {
        default: (ctx: unknown) => Promise<void>;
      };
    const listeners = new Map<string, ((payload: Record<string, unknown>) => unknown)[]>();
    const emitted: { type: string; payload: Record<string, unknown> }[] = [];
    const ctx = {
      reflect: {
        get(): never {
          throw new Error('没有这个服务');
        },
      },
      on(event: string, listener: (payload: Record<string, unknown>) => unknown) {
        listeners.set(event, [...(listeners.get(event) ?? []), listener]);
        return () => undefined;
      },
      emit(event: string, payload: Record<string, unknown>) {
        emitted.push({ type: event, payload });
        for (const listener of listeners.get(event) ?? []) void listener(payload);
      },
      effect(callback: () => (() => void) | void) {
        const dispose = callback();
        return typeof dispose === 'function' ? dispose : () => undefined;
      },
    };
    await approvalsServer.default(ctx);
    ctx.emit('approvals/command', {
      op: 'plan',
      sessionId: 's-1:feng',
      id: 'p1',
      taskId: 's-1',
      steps: ['改标题'],
    });
    ctx.emit('approvals/command', { op: 'dropPlan', sessionId: 's-1:feng', planId: 'p1' });
    await Promise.resolve();
    const decision = emitted.find((entry) => entry.type === 'approvals/decision');
    expect(decision?.payload).toMatchObject({ approvalId: 'p1', allowed: false, dropped: true });
  });
});

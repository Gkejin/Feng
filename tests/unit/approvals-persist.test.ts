/**
 * 审批卡和计划落盘：关库再开一次，相当于重启应用。定下的卡还在，「最近定下的」看得到；
 * 重启时还没定的卡和计划标成已失效（提它的成员那一轮跟着应用一起断了），不能再批。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createApprovalsStore, openStore, type Store } from '../../packages/store/src/index';

const approvalsServer = (await import('../../plugins/approvals/server/index.mjs')) as unknown as {
  default: (ctx: unknown) => Promise<void>;
};

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const dirs: string[] = [];
const opened: Store[] = [];
afterEach(() => {
  for (const store of opened.splice(0)) {
    store.close();
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'approvals-persist-'));
  dirs.push(dir);
  return join(dir, 'settings.db');
}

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
};

type Payload = Record<string, unknown>;

async function startApprovals(path: string) {
  const store = openStore(path, migrationsDir);
  opened.push(store);
  const listeners = new Map<string, Set<(payload: Payload) => void>>();
  const emitted: { type: string; payload: Payload }[] = [];
  const ctx = {
    'approvals:store': createApprovalsStore(store),
    on(event: string, listener: (payload: Payload) => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
    emit(event: string, payload: Payload) {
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
  const stateOf = (sessionId: string) =>
    emitted
      .filter(
        (event) =>
          event.type === 'approvals/state' &&
          (event.payload['state'] as Payload)['sessionId'] === sessionId,
      )
      .at(-1)?.payload['state'] as { queue: Payload[]; plans: Payload[] } | undefined;
  return {
    emitted,
    stateOf,
    command: (payload: Payload) => ctx.emit('approvals/command', payload),
  };
}

describe('审批卡和计划重启后还在', () => {
  it('定下的照旧，没定的卡和计划标成已失效；失效的计划不能再批', async () => {
    const path = tempDb();
    const first = await startApprovals(path);
    const session = 'c1~claude';
    first.command({
      op: 'enqueue',
      sessionId: session,
      card: { ...card, approvalId: 'ap-done', toolCallId: 't1' },
    });
    first.command({
      op: 'enqueue',
      sessionId: session,
      card: { ...card, approvalId: 'ap-wait', toolCallId: 't2' },
    });
    first.command({ op: 'approve', sessionId: session, approvalId: 'ap-done' });
    first.command({ op: 'plan', sessionId: session, taskId: 'task-plan', steps: ['先看', '再改'] });

    const second = await startApprovals(path);
    const restored = second.stateOf(session);
    expect(restored?.queue.map((item) => [item['approvalId'], item['status']])).toEqual([
      ['ap-done', 'approved'],
      ['ap-wait', 'expired'],
    ]);
    expect(restored?.queue[1]).toMatchObject({ restarted: true });
    expect(restored?.plans[0]).toMatchObject({ taskId: 'task-plan', expired: true });

    // 失效的计划点「按此执行」不生效，也不发决定。
    const planId = String(restored?.plans[0]?.['id']);
    second.command({ op: 'executePlan', sessionId: session, planId });
    expect(second.stateOf(session)?.plans[0]).toMatchObject({ approved: false, expired: true });
    expect(second.emitted.some((event) => event.type === 'approvals/decision')).toBe(false);

    // 再重启一次：已失效的照旧是已失效，不会又变回待批。
    const third = await startApprovals(path);
    expect(third.stateOf(session)?.queue.map((item) => item['status'])).toEqual([
      'approved',
      'expired',
    ]);
  });

  it('未决卡全部读回、已决卡只留最近 50 张', async () => {
    const path = tempDb();
    const first = await startApprovals(path);
    const session = 'c1~claude';
    // 3 张未决先入队（更早），重启后一张都不能被张数上限挤掉。
    for (let i = 0; i < 3; i += 1) {
      first.command({
        op: 'enqueue',
        sessionId: session,
        card: { ...card, approvalId: `wait-${i}`, toolCallId: `w-${i}` },
      });
    }
    // 250 张已决（merge: false 的卡不合并，各占一张）。
    for (let i = 0; i < 250; i += 1) {
      const approvalId = `done-${String(i).padStart(3, '0')}`;
      first.command({
        op: 'enqueue',
        sessionId: session,
        card: { ...card, approvalId, toolCallId: `t-${i}` },
      });
      first.command({ op: 'approve', sessionId: session, approvalId });
    }

    const second = await startApprovals(path);
    const restored = second.stateOf(session);
    const queue = restored?.queue ?? [];
    const pending = queue.filter((item) => String(item['approvalId']).startsWith('wait-'));
    const decided = queue.filter((item) => String(item['approvalId']).startsWith('done-'));
    expect(pending.map((item) => item['approvalId']).sort()).toEqual([
      'wait-0',
      'wait-1',
      'wait-2',
    ]);
    expect(decided).toHaveLength(50);
    expect(queue).toHaveLength(53);
    // pending 重启后变 expired 是既定做法。
    for (const item of pending) {
      expect(item['status']).toBe('expired');
    }
  });
});

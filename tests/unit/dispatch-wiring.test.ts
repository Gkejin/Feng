import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { wireCenterDispatcher } from '../../plugins/dispatch/center-wiring.mjs';
import { statusSummaryOf } from '../../plugins/dispatch/delivery.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
import { createDispatchState, viewState } from '../../plugins/dispatch/state.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;

/** 派活跳过表里的一条。 */
interface SkippedEntry {
  taskId: string;
  reason: string;
  at: number;
}
const noop = () => undefined;

function setupSummary() {
  const center = createCenterService({ now: () => 1_000 });
  const sessionIds: string[] = [];
  const collectCalls: { task: unknown; baseline: unknown; reply: string }[] = [];
  const dispatcher = createCenterDispatcher({
    center: () => center,
    plan: () => ({ memberId: 'feng', fallbacks: [] }),
    freeSlots: () => 3,
    newSessionId: () => 's1',
    prepareWorkspace: () =>
      Promise.resolve({ cwd: 'D:/副本/t1', worktreePath: 'D:/副本/t1', baseCommit: 'base-1' }),
    start: (config: Record<string, unknown>) => sessionIds.push(String(config['sessionId'])),
    prompt: noop,
    close: noop,
    collectChanges: (task: unknown, baseline: unknown, reply: string) => {
      collectCalls.push({ task, baseline, reply });
      return Promise.resolve({ changedFiles: ['src/a.ts'], summary: statusSummaryOf(reply) });
    },
    merge: () => Promise.resolve({ ok: true }),
    snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
    headOf: () => Promise.resolve('head-1'),
    limitOf: () => 3,
    paused: () => false,
    now: () => 1_000,
  });
  return { center, dispatcher, sessionIds, collectCalls };
}

function setupSkipped() {
  const center = createCenterService({ now: () => 1_000 });
  const state = createDispatchState() as unknown as { skipped: SkippedEntry[] };
  const dispatcher = wireCenterDispatcher({
    ctx: { 'task-board:center': center },
    resources: {},
    startAndPrompt: noop,
    emitAcp: noop,
    emitWorktree: noop,
    promptCheckpoint: noop,
    dispatchRulesService: () => ({ get: () => ({ members: [] }), plan: () => null }),
    runningCountsByMember: () => ({}),
    limitOf: () => 3,
    duty: () => ({}),
    resting: () => false,
    labelOf: (memberId: string) => memberId,
    paused: () => false,
    freemem: () => 8 * 1024 ** 3,
    log: noop,
    recordSkipped: (entry: SkippedEntry) => {
      state.skipped.unshift(entry);
      if (state.skipped.length > 50) state.skipped.length = 50;
    },
  });
  return { center, dispatcher, state };
}

describe('内置派活生产接线', () => {
  it('交回摘要用成员最后一条回复的「状态：」行，不再截整段回复', async () => {
    const env = setupSummary();
    const published = env.center.publish(scheduler, {
      dispatchNow: true,
      title: '改甲',
      goal: '甲能用',
      repoPath: 'D:/仓库',
      writeScope: ['src/a.ts'],
      steps: ['改 src/a.ts'],
      verify: '跑单测',
    });
    expect(published.error).toBe('');
    await env.dispatcher.tick();

    const sessionId = String(env.sessionIds[0]);
    const reply = '前面说了几句\n状态：做完\n提交号：abc1234\n验收：三个单测全过';
    env.dispatcher.onUpdate({ sessionId, kind: 'message', round: 1, text: reply });
    await env.dispatcher.onAttention({ sessionId, reason: 'completed', title: '', body: '' });

    expect(env.collectCalls[0]?.reply).toBe(reply);
    expect(env.center.view().tasks[0]?.submission?.summary).toBe(
      '状态：做完\n提交号：abc1234\n验收：三个单测全过',
    );
  });

  it('一轮没派成：跳过原因进派活状态，新的在前', async () => {
    const env = setupSkipped();
    const published = env.center.publish(scheduler, {
      dispatchNow: true,
      title: '改甲',
      goal: '甲能用',
      repoPath: 'D:/仓库',
      writeScope: ['src/a.ts'],
      steps: ['改 src/a.ts'],
      verify: '跑单测',
    });
    expect(published.error).toBe('');
    await env.dispatcher.tick();

    const raw = viewState(env.state)['skipped'];
    const skipped: SkippedEntry[] = Array.isArray(raw) ? (raw as SkippedEntry[]) : [];
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ taskId: published.task!.id, reason: 'no_member' });
    expect(env.dispatcher.skipped()).toEqual(skipped);
  });
});

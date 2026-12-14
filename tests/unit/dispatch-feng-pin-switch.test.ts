import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { wireCenterDispatcher } from '../../plugins/dispatch/center-wiring.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const noop = () => undefined;

interface Started {
  config: Record<string, unknown>;
  prompt: string;
}

interface Stall {
  since: number;
  reason: string;
}

interface Skip {
  taskId: string;
  reason: string;
  at: number;
}

function setup(options: { takeFengPins?: () => boolean; slots?: number } = {}) {
  const clock = 1_000;
  const center = createCenterService({ now: () => clock });
  const started: Started[] = [];
  const logs: string[] = [];
  const slots = options.slots ?? 3;

  const dispatcher = createCenterDispatcher({
    center: () => center,
    takeFengPins: options.takeFengPins ?? (() => false),
    plan(
      _card: string,
      request: { memberId?: string; duty: Record<string, boolean> },
    ): { memberId: string; model?: string; fallbacks?: string[] } | null {
      const pick = request.memberId ?? 'feng';
      return { memberId: pick, model: 'm-main', fallbacks: [] };
    },
    freeSlots: () => slots,
    newSessionId: (memberId: string, taskId: string) => taskId + '-' + memberId + '-1',
    prepareWorkspace: (task: { id: string }) =>
      Promise.resolve({
        cwd: 'D:/副本/' + task.id,
        worktreePath: 'D:/副本/' + task.id,
        baseCommit: 'base-1',
      }),
    start: (config: Record<string, unknown>, prompt: string) => {
      started.push({ config, prompt });
    },
    prompt: noop,
    close: noop,
    collectChanges: () => Promise.resolve({ changedFiles: ['src/a.ts'] }),
    merge: () => Promise.resolve({ ok: true }),
    headOf: () => Promise.resolve('head-1'),
    snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
    limitOf: () => slots,
    labelOf: (memberId: string) => memberId,
    paused: () => false,
    now: () => clock,
    magpieReachable: () => true,
    log: (line: string) => logs.push(line),
  });

  return {
    center,
    dispatcher,
    started,
    logs,
    skipped: () => dispatcher.skipped() as Skip[],
    stall: () => (dispatcher as unknown as { stall(): Stall | null }).stall(),
    taskOf(taskId: string) {
      return (center.view().tasks as unknown as Record<string, unknown>[]).find(
        (task) => task['id'] === taskId,
      );
    },
    publish() {
      const published = center.publish(scheduler, {
        dispatchNow: true,
        title: '改甲',
        goal: '甲能用',
        repoPath: 'D:/仓库',
        writeScope: ['src'],
        steps: ['改 src/a.ts'],
        verify: '跑单测',
        pinnedMember: 'feng',
      });
      expect(published.error).toBe('');
      return published.task!.id;
    },
  };
}

function setupWiring(on: boolean) {
  const center = createCenterService({ now: () => 1_000 });
  let planCalls = 0;
  const dispatcher = wireCenterDispatcher({
    ctx: {
      'task-board:center': center,
      'settings:service': {
        all: () => ({ values: { 'dispatch.builtinTakesFengPins': on } }),
      },
    },
    resources: {},
    startAndPrompt: noop,
    emitAcp: noop,
    emitWorktree: noop,
    promptCheckpoint: noop,
    dispatchRulesService: () => ({
      get: () => ({ members: [] }),
      plan: () => {
        planCalls += 1;
        return null;
      },
    }),
    runningCountsByMember: () => ({}),
    limitOf: () => 3,
    duty: () => ({}),
    resting: () => false,
    labelOf: (memberId: string) => memberId,
    paused: () => false,
    freemem: () => 8 * 1024 ** 3,
    log: noop,
  });
  const published = center.publish(scheduler, {
    dispatchNow: true,
    title: '改甲',
    goal: '甲能用',
    repoPath: 'D:/仓库',
    readOnly: true,
    steps: ['看 src/a.ts'],
    verify: '跑单测',
    pinnedMember: 'feng',
  });
  expect(published.error).toBe('');
  return {
    dispatcher,
    planCalls: () => planCalls,
    skipped: () => dispatcher.skipped() as Skip[],
    taskId: published.task!.id,
  };
}

describe('内置派活接管点名风的件', () => {
  it('开关关着：点名风的件记「交给派满风」、不起会话、不算停摆', async () => {
    const env = setup();
    const id = env.publish();

    await env.dispatcher.tick();
    expect(env.started).toHaveLength(0);
    expect(env.skipped()).toEqual([{ taskId: id, reason: '交给派满风', at: 1_000 }]);
    expect(env.taskOf(id)?.['status']).toBe('open');
    expect(env.logs).toContain('任务中心：' + id + ' 交给派满风');

    await env.dispatcher.tick();
    await env.dispatcher.tick();
    await env.dispatcher.tick();
    expect(env.stall()).toBeNull();
  });

  it('开关开着：点名风的件按普通件起会话，不记「交给派满风」', async () => {
    const env = setup({ takeFengPins: () => true });
    const id = env.publish();

    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    expect(env.started[0]?.config['memberId']).toBe('feng');
    expect(env.taskOf(id)?.['status']).toBe('claimed');
    expect(env.skipped()).toEqual([]);
  });

  it('开关开着：停摆判定照普通件算点名风的件', async () => {
    const env = setup({ takeFengPins: () => true, slots: 0 });
    env.publish();

    await env.dispatcher.tick();
    await env.dispatcher.tick();
    await env.dispatcher.tick();

    expect(env.stall()?.reason).toBe('名额满');
    expect(env.logs).toContain('停摆：名额满');
  });

  it('接线每拍从设置读开关：关着不预检，开着按普通件预检', async () => {
    const off = setupWiring(false);
    await off.dispatcher.tick();
    expect(off.planCalls()).toBe(0);
    expect(off.skipped().some((row) => row.reason === '交给派满风')).toBe(true);

    const on = setupWiring(true);
    await on.dispatcher.tick();
    expect(on.planCalls()).toBeGreaterThan(0);
    expect(on.skipped().some((row) => row.reason === '交给派满风')).toBe(false);
  });
});

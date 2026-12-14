import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
import { createDispatchState, viewState } from '../../plugins/dispatch/state.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;

interface Started {
  config: Record<string, unknown>;
  prompt: string;
}

interface Plan {
  memberId: string;
  model?: string;
  fallbacks?: string[];
}

function setup(options: { members?: string[]; slots?: number } = {}) {
  let clock = 1_000;
  const center = createCenterService({ now: () => clock });
  const started: Started[] = [];
  const skippedRecords: { taskId: string; reason: string; at: number }[] = [];
  const logs: string[] = [];
  let members = [...(options.members ?? ['feng'])];
  let slots = options.slots ?? 3;
  let paused = false;
  let magpieUp = true;
  const dispatcher = createCenterDispatcher({
    center: () => center,
    plan(
      _card: string,
      request: { memberId?: string; duty: Record<string, boolean> },
    ): Plan | null {
      const pick =
        request.memberId !== undefined && request.memberId !== ''
          ? request.memberId
          : members.find((id) => request.duty[id] !== false);
      return pick === undefined ? null : { memberId: pick, model: 'm-main', fallbacks: [] };
    },
    freeSlots: () => slots,
    newSessionId: (memberId: string, taskId: string) => `${taskId}-${memberId}-${started.length}`,
    prepareWorkspace: (task: { id: string }) =>
      Promise.resolve({
        cwd: `D:/副本/${task.id}`,
        worktreePath: `D:/副本/${task.id}`,
        baseCommit: 'base-1',
      }),
    start: (config: Record<string, unknown>, prompt: string) => {
      started.push({ config, prompt });
    },
    prompt: () => undefined,
    close: () => undefined,
    collectChanges: () => Promise.resolve({ changedFiles: ['src/a.ts'] }),
    merge: () => Promise.resolve({ ok: true }),
    headOf: () => Promise.resolve('head-1'),
    snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
    limitOf: () => slots,
    labelOf: (memberId: string) => memberId,
    paused: () => paused,
    now: () => clock,
    magpieReachable: () => magpieUp,
    recordSkipped: (entry: { taskId: string; reason: string; at: number }) =>
      skippedRecords.push(entry),
    log: (message: string) => logs.push(message),
  });
  return {
    center,
    dispatcher,
    started,
    skipped: skippedRecords,
    logs,
    setSlots: (next: number) => {
      slots = next;
    },
    setMembers: (next: string[]) => {
      members = [...next];
    },
    pause: (next: boolean) => {
      paused = next;
    },
    setMagpieUp: (next: boolean) => {
      magpieUp = next;
    },
    tickClock: (ms: number) => {
      clock += ms;
    },
  };
}

function publish(env: ReturnType<typeof setup>, extra: Record<string, unknown> = {}) {
  const result = env.center.publish(scheduler, {
    dispatchNow: true,
    title: '改甲',
    goal: '甲能用',
    repoPath: 'D:/仓库',
    writeScope: ['src'],
    steps: ['改 src/a.ts'],
    verify: '跑单测',
    ...extra,
  });
  expect(result.error).toBe('');
  return result.task!.id;
}

interface DispatcherStall {
  stall(): { since: number; reason: string } | null;
}

function stallOf(env: ReturnType<typeof setup>) {
  return (env.dispatcher as unknown as DispatcherStall).stall();
}

describe('派活停摆', () => {
  it('连着三轮有件却 0 派出：进停摆，原因取这三轮跳过原因里最多的那条，记通知', async () => {
    const env = setup({ members: ['feng'], slots: 0 });
    publish(env, { writeScope: ['a'] });
    publish(env, { writeScope: ['b'] });
    await env.dispatcher.tick();
    expect(stallOf(env)).toBeNull();
    await env.dispatcher.tick();
    expect(stallOf(env)).toBeNull();
    // 第三轮换成谁都接不了，让「名额满」仍是这几轮里最多的。
    env.setMembers([]);
    await env.dispatcher.tick();
    const stall = stallOf(env);
    expect(stall).not.toBeNull();
    expect(stall!.since).toBe(1_000);
    expect(stall!.reason).toBe('名额满');
    expect(env.logs).toContain('停摆：名额满');
  });

  it('连着两轮有件 0 派出：不算停摆', async () => {
    const env = setup({ members: ['feng'], slots: 0 });
    publish(env);
    await env.dispatcher.tick();
    await env.dispatcher.tick();
    expect(stallOf(env)).toBeNull();
    expect(env.logs.some((line) => line.startsWith('停摆'))).toBe(false);
  });

  it('进停摆后派出一件：解除停摆并记通知', async () => {
    const env = setup({ members: ['feng'], slots: 0 });
    publish(env);
    await env.dispatcher.tick();
    await env.dispatcher.tick();
    await env.dispatcher.tick();
    expect(stallOf(env)).not.toBeNull();
    env.setSlots(2);
    await env.dispatcher.tick();
    expect(stallOf(env)).toBeNull();
    expect(env.logs).toContain('停摆解除');
  });

  it('自动派给成员关着：不算停摆', async () => {
    const env = setup({ members: ['feng'], slots: 0 });
    publish(env);
    env.pause(true);
    await env.dispatcher.tick();
    await env.dispatcher.tick();
    await env.dispatcher.tick();
    await env.dispatcher.tick();
    expect(stallOf(env)).toBeNull();
    expect(env.logs.some((line) => line.startsWith('停摆'))).toBe(false);
  });

  it('Magpie 连不上连着三轮：进停摆，原因记 Magpie 连不上', async () => {
    const env = setup({ members: ['feng'], slots: 3 });
    publish(env);
    env.setMagpieUp(false);
    await env.dispatcher.tick();
    await env.dispatcher.tick();
    await env.dispatcher.tick();
    const stall = stallOf(env);
    expect(stall).not.toBeNull();
    expect(stall!.reason).toBe('Magpie 连不上');
  });

  it('派活状态带出 stall：默认 null，置了带 { since, reason }', () => {
    const state = createDispatchState() as Record<string, unknown>;
    expect(viewState(state)['stall']).toBeNull();
    state['stall'] = { since: 2_000, reason: '没成员能接' };
    expect(viewState(state)['stall']).toEqual({ since: 2_000, reason: '没成员能接' });
    state['stall'] = null;
    expect(viewState(state)['stall']).toBeNull();
  });
});

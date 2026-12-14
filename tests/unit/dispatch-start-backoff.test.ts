import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

/**
 * 派活防重试风暴（实机高优缺陷 A）：派不出去的活（起不来、预检没成员能接）以前每一拍都再领一次、
 * 再失败一次，状态事件又把派活叫起来，200ms 一轮地 claim→fail→requeue，内存从 463MB 涨到 2.7GB，
 * 把基座的事件循环一起堵死。这里盯三件事：一轮里只试一次、冷却窗口内不再试、过冷却或任务改过能重派。
 */

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
/** 冷却的梯度（和 center-dispatch.mjs 的 START_BACKOFF_MS 对齐）。 */
const BACKOFF_MS = [10_000, 30_000, 60_000, 300_000];

interface Started {
  config: Record<string, unknown>;
  prompt: string;
}

interface Plan {
  memberId: string;
  model?: string;
  fallbacks?: string[];
}

interface SetupOptions {
  members?: string[];
  /** 起会话一直失败：模拟 deps.start 起不来。 */
  failStart?: boolean;
  /** 只有第一次起会话失败，之后能起来：验过冷却后能正常重派。 */
  failFirstStart?: boolean;
  /** 预检给什么：默认按成员名挑，返回 null 表示没成员能接。 */
  plan?: (request: { memberId: string; duty: Record<string, boolean> }) => Plan | null;
}

function setup(options: SetupOptions = {}) {
  /** 时钟由用例拨：冷却全按这个算，不靠真等 10 秒。 */
  let clock = 1_000;
  const center = createCenterService({ now: () => clock });
  const started: Started[] = [];
  const logs: string[] = [];
  let startCalls = 0;
  let planCalls = 0;
  const members = options.members ?? ['feng', 'marvis'];

  /** 试过的任务：冷却窗口里不该再 claim，代际号也不会再涨。 */
  const taskOf = (taskId: string) =>
    (center.view().tasks as unknown as Record<string, unknown>[]).find(
      (item) => item['id'] === taskId,
    );

  const dispatcher = createCenterDispatcher({
    center: () => center,
    plan(_card: string, request: { memberId: string; duty: Record<string, boolean> }) {
      planCalls += 1;
      if (options.plan !== undefined) return options.plan(request);
      const pick =
        request.memberId !== ''
          ? request.memberId
          : members.find((id) => request.duty[id] !== false);
      return pick === undefined
        ? null
        : { memberId: pick, model: 'm-main', fallbacks: ['m-backup'] };
    },
    freeSlots: () => 3,
    limitOf: () => 3,
    newSessionId: (memberId: string, taskId: string) => `${taskId}-${memberId}-${startCalls}`,
    prepareWorkspace: (task: { id: string }) =>
      Promise.resolve({
        cwd: `D:/副本/${task.id}`,
        worktreePath: `D:/副本/${task.id}`,
        baseCommit: 'base-1',
      }),
    removeWorktree: () => Promise.resolve({ ok: true }),
    start: (config: Record<string, unknown>, prompt: string) => {
      startCalls += 1;
      if (options.failStart === true) throw new Error('spawn 失败');
      if (options.failFirstStart === true && startCalls === 1) throw new Error('spawn 失败');
      started.push({ config, prompt });
    },
    prompt: () => undefined,
    close: () => undefined,
    collectChanges: () => Promise.resolve({ changedFiles: [] }),
    merge: () => Promise.resolve({ ok: true }),
    headOf: () => Promise.resolve('head-1'),
    snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
    labelOf: (memberId: string) => memberId,
    paused: () => false,
    now: () => clock,
    log: (line: string) => logs.push(line),
  });

  return {
    center,
    dispatcher,
    started,
    logs,
    startCalls: () => startCalls,
    planCalls: () => planCalls,
    /** 领过几次：任务中心的代际号每领一次加一，冷却窗口里不该再涨。 */
    claimCalls: (taskId: string) => Number(taskOf(taskId)?.['claimEpoch'] ?? 0),
    task: taskOf,
    /** 时钟往后拨再跑一拍。 */
    async advance(ms: number) {
      clock += ms;
      await dispatcher.tick();
    },
    async tick(times = 1) {
      for (let index = 0; index < times; index += 1) await dispatcher.tick();
    },
  };
}

function publish(env: ReturnType<typeof setup>): string {
  const result = env.center.publish(scheduler, {
    dispatchNow: true,
    title: '改甲',
    goal: '甲能用',
    repoPath: '',
    readOnly: true,
    steps: ['改 src/a.ts'],
    verify: '跑单测',
  });
  expect(result.error).toBe('');
  return result.task!.id;
}

function failuresOf(env: ReturnType<typeof setup>, taskId: string): unknown[] {
  const task = env.task(taskId);
  return (task?.['failures'] ?? []) as unknown[];
}

describe('派活防重试风暴：起不来就退避，不自己把自己叫起来', () => {
  it('一轮只试一次；冷却窗口内不再领、不再失败、不刷日志', async () => {
    // 四个成员：起不来的人会被排除，还有下一个能试，退避的梯度才数得清。
    const env = setup({ members: ['feng', 'marvis', 'claude', 'codex'], failStart: true });
    const taskId = publish(env);

    await env.tick();
    // 一轮里只起一次：以前起不来会把同一轮扩成无数圈，200ms 一轮。
    expect(env.startCalls()).toBe(1);
    expect(failuresOf(env, taskId)).toHaveLength(1);
    expect(env.task(taskId)?.['status']).toBe('open');
    const logsAfterFailure = env.logs.length;

    // 冷却窗口（10 秒）里第一拍：最多记一行跳过、一行停摆，不再领、不再失败。
    await env.tick();
    expect(env.startCalls()).toBe(1);
    expect(env.claimCalls(taskId)).toBe(1);
    expect(failuresOf(env, taskId)).toHaveLength(1);
    expect(env.logs.length - logsAfterFailure).toBeLessThanOrEqual(2);

    // 再连着跑 4 拍，全在 200ms 内：一次都不许再领，日志也不许一行接一行地刷（以前每拍 20 行）。
    await env.tick(4);
    expect(env.startCalls()).toBe(1);
    expect(env.claimCalls(taskId)).toBe(1);
    expect(failuresOf(env, taskId)).toHaveLength(1);
    expect(env.logs.length - logsAfterFailure).toBeLessThanOrEqual(3);
    // 同一个原因只写一行：刷屏的话这里会出现一串一样的。
    expect(new Set(env.logs).size).toBe(env.logs.length);

    // 过了第一个冷却点，才再试一次（这一次等 30 秒）。
    await env.advance(BACKOFF_MS[0]!);
    expect(env.startCalls()).toBe(2);
    expect(failuresOf(env, taskId)).toHaveLength(2);

    // 再进冷却：这 1 秒内跑几拍都不动。
    await env.advance(1_000);
    await env.tick(3);
    expect(env.startCalls()).toBe(2);

    // 30 秒到了再试第三次：任务中心失败满 3 次放去等重排，派活不再碰它。
    await env.advance(BACKOFF_MS[1]!);
    expect(env.startCalls()).toBe(3);
    expect(env.task(taskId)?.['status']).toBe('replan');
    await env.tick(2);
    expect(env.startCalls()).toBe(3);
  });

  it('过了冷却能正常重派：第一次起不来，10 秒后派成', async () => {
    const env = setup({ failFirstStart: true });
    const taskId = publish(env);

    await env.tick();
    expect(env.startCalls()).toBe(1);
    expect(failuresOf(env, taskId)).toHaveLength(1);
    expect(env.task(taskId)?.['status']).toBe('open');

    // 冷却里不派。
    await env.tick(2);
    expect(env.startCalls()).toBe(1);

    // 冷却到了，照常派：会话起来、这件标成在做。
    await env.advance(BACKOFF_MS[0]!);
    expect(env.startCalls()).toBe(2);
    expect(env.started).toHaveLength(1);
    expect(env.task(taskId)?.['status']).toBe('claimed');
  });

  it('没在岗成员能接：不 claim、不记失败，一拍只预检一次', async () => {
    const env = setup({ plan: () => null });
    const taskId = publish(env);

    await env.tick();
    expect(env.startCalls()).toBe(0);
    expect(env.claimCalls(taskId)).toBe(0);
    expect(failuresOf(env, taskId)).toHaveLength(0);
    expect(env.task(taskId)?.['status']).toBe('open');
    const plansAfterFirst = env.planCalls();
    // 预检没过的那一笔记进了跳过表，但不 claim、不 fail、不 requeue。
    expect(env.logs.some((line) => line.includes('没成员能接'))).toBe(true);

    // 冷却里连着几拍：每一拍最多再预检一次（看有没有成员上线），不会在一拍里反复转圈。
    for (let index = 0; index < 4; index += 1) {
      const before = env.planCalls();
      await env.tick();
      expect(env.planCalls() - before).toBeLessThanOrEqual(1);
    }
    expect(env.claimCalls(taskId)).toBe(0);
    expect(env.startCalls()).toBe(0);
    expect(env.planCalls() - plansAfterFirst).toBeLessThanOrEqual(4);
    expect(failuresOf(env, taskId)).toHaveLength(0);
  });

  it('成员上线了就在冷却里也能马上派，不干等冷却过去', async () => {
    let online = false;
    const env = setup({
      plan: () => (online ? { memberId: 'feng', model: 'm-main', fallbacks: [] } : null),
    });
    const taskId = publish(env);

    await env.tick();
    expect(env.startCalls()).toBe(0);
    // 成员上线：还在冷却里，但预检过了就照常派。
    online = true;
    await env.tick();
    expect(env.startCalls()).toBe(1);
    expect(env.task(taskId)?.['status']).toBe('claimed');
  });
});

describe('派活防重试风暴：任务改过就清掉冷却', () => {
  it('改派给了别人：冷却清掉，当拍就重派', async () => {
    const env = setup({ failStart: true });
    const taskId = publish(env);
    await env.tick();
    expect(env.startCalls()).toBe(1);

    const moved = env.center.reassign(scheduler, { taskId, memberId: 'marvis' });
    expect(moved.error).toBe('');
    await env.tick();
    expect(env.startCalls()).toBe(2);
    expect(env.task(taskId)?.['pinnedMember']).toBe('marvis');
  });

  it('需求改了版本：冷却清掉，当拍就重派', async () => {
    const env = setup({ failStart: true });
    const taskId = publish(env);
    await env.tick();
    expect(env.startCalls()).toBe(1);

    const edited = env.center.edit(scheduler, {
      taskId,
      note: '甲要能跳起来',
      changes: { goal: '甲能跳起来' },
    });
    expect(edited.error).toBe('');
    expect(env.task(taskId)?.['version']).toBe(2);
    await env.tick();
    expect(env.startCalls()).toBe(2);
  });
});

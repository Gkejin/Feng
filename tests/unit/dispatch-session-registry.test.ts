import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const membersHealthUrl = new URL(
  '../../plugins/dispatch/server/members-health.mjs',
  import.meta.url,
).href;
const { createMembersHealth } = (await import(membersHealthUrl)) as {
  createMembersHealth: (shared: Record<string, unknown>) => {
    runningCountsByMember: () => Record<string, number>;
  };
};

const COMMAND_EVENT = 'dispatch/command';
const ACP_STATE_EVENT = 'acp/state';
const ACP_PAUSE_EVENT = 'acp/pause';
const BOARD_STATE_EVENT = 'task-board/state';
const GROUPS_SESSION_DELETED_EVENT = 'groups/session-deleted';
const DISPATCH_STATE_EVENT = 'dispatch/state';
const REGISTRY_FILE = '派活会话登记.json';
const DATA_DIR = '/data/dispatch';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

interface CenterTask {
  readonly id: string;
  readonly status: string;
  readonly claim: Record<string, unknown> | null;
}

interface Harness {
  readonly events: HarnessEvent[];
  dispatch(payload: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  runningSessions(): Record<string, unknown>[];
  close(): void;
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function waitFor(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
  await settle();
}

interface HarnessOptions {
  /** 问成员会话还在不在等多久（默认 20 秒）：单测调小，别真等。 */
  readonly probeTimeoutMs?: number;
}

function registryOf(store: Map<string, string>): Record<string, unknown>[] {
  const raw = store.get(join(DATA_DIR, REGISTRY_FILE));
  if (raw === undefined) return [];
  const data = JSON.parse(raw) as { sessions?: Record<string, unknown>[] };
  return Array.isArray(data.sessions) ? data.sessions : [];
}

function seedRegistry(store: Map<string, string>, pid: number): void {
  store.set(
    join(DATA_DIR, REGISTRY_FILE),
    JSON.stringify({
      version: 1,
      sessions: [
        {
          taskId: 'keep-task',
          memberId: 'member-a',
          sessionId: 'keep-session',
          pid,
          startedAt: 1_000,
        },
      ],
    }),
  );
}

async function makeHarness(
  store: Map<string, string>,
  center: ReturnType<typeof createCenterService>,
  pidAlive: (pid: number) => boolean,
  options: HarnessOptions = {},
): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  const cleanups: (() => void)[] = [];
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) {
        void handler(payload);
      }
    },
    on(event: string, handler: Listener) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
      };
    },
    effect(run: () => (() => void) | void) {
      const stop = run();
      if (typeof stop === 'function') cleanups.push(stop);
      return () => undefined;
    },
    fs() {
      return {
        readText(path: string): Promise<string> {
          return Promise.resolve(store.get(path) ?? '');
        },
        writeTextAtomic(path: string, text: string): Promise<void> {
          store.set(path, text);
          return Promise.resolve();
        },
      };
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    'task-board:center': center,
  };
  const resources = {
    dataDir: DATA_DIR,
    pluginDir: '/plugins/dispatch',
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: (run: () => void, ms: number) => {
        const handle = globalThis.setTimeout(run, ms);
        return { dispose: () => globalThis.clearTimeout(handle) };
      },
    },
    pidIsAlive: pidAlive,
    ...(options.probeTimeoutMs === undefined
      ? {}
      : { sessionProbeTimeoutMs: options.probeTimeoutMs }),
  };
  await applyDispatch(ctx, resources);
  return {
    events,
    async dispatch(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await settle();
    },
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) {
        await handler(payload);
      }
      await settle();
    },
    runningSessions() {
      const snapshot = events.filter((item) => item.event === DISPATCH_STATE_EVENT).at(-1)?.payload[
        'state'
      ];
      const sessions =
        snapshot !== undefined && typeof snapshot === 'object' && snapshot !== null
          ? (snapshot as Record<string, unknown>)['runningSessions']
          : [];
      return Array.isArray(sessions) ? (sessions as Record<string, unknown>[]) : [];
    },
    close() {
      for (const stop of cleanups.splice(0)) stop();
    },
  };
}

function taskOf(
  center: ReturnType<typeof createCenterService>,
  id: string,
): CenterTask | undefined {
  return (center.view().tasks as unknown as CenterTask[]).find((item) => item.id === id);
}

function requeuedCount(events: HarnessEvent[], taskId: string): number {
  return events.filter((item) => {
    if (item.event !== 'dispatch/notice' || item.payload['kind'] !== 'task_center') return false;
    const message = item.payload['message'];
    return typeof message === 'string' && message.includes(taskId);
  }).length;
}

/** 派活发给指定会话编号的 acp/command start 次数。 */
function acpStartsOf(events: HarnessEvent[], sessionId: string): number {
  return events.filter(
    (item) =>
      item.event === 'acp/command' &&
      item.payload['op'] === 'start' &&
      item.payload['sessionId'] === sessionId,
  ).length;
}

/** keep-task 的「中断了」记号：重启、关机时会话没了记在这里（本文件的 CenterTask 类型没列这一项）。 */
function interruptedOf(center: ReturnType<typeof createCenterService>): { reason?: string } | null {
  const task = center.view().tasks.find((item) => item.id === 'keep-task') as
    { interrupted?: { reason?: string } | null } | undefined;
  return task?.interrupted ?? null;
}

/** 按通知种类和可选任务编号筛选 dispatch/notice。 */
function noticesOfKind(events: HarnessEvent[], kind: string, taskId = ''): HarnessEvent[] {
  return events.filter(
    (item) =>
      item.event === 'dispatch/notice' &&
      item.payload['kind'] === kind &&
      (taskId === '' || item.payload['taskId'] === taskId),
  );
}

describe('派活会话登记存进库', () => {
  it('登记里 pid 活着时重启不重排，会话接回 runningSessions', async () => {
    const store = new Map<string, string>();
    const center = createCenterService({ now: () => 1_000 });
    seedRegistry(store, 43_211);
    center.publish(
      { role: 'scheduler' },
      {
        id: 'keep-task',
        title: '任务 keep',
        goal: '把 keep 改好',
        readOnly: false,
        writeScope: ['*'],
        steps: ['按任务卡做'],
        verify: '跑单测',
      },
    );
    center.claim(
      { role: 'dispatcher' },
      { taskId: 'keep-task', memberId: 'member-a', sessionId: 'keep-session' },
    );

    const harness = await makeHarness(store, center, (pid) => pid === 43_211);
    expect(harness.runningSessions()).toEqual([
      expect.objectContaining({ sessionId: 'keep-session', memberId: 'member-a' }),
    ]);

    // 暂停派活，免得任务中心自己的派活程序抢先对账，只验派活这一处。
    await harness.emit(ACP_PAUSE_EVENT, { paused: true });
    await harness.emit(BOARD_STATE_EVENT, {
      pluginId: 'task-board',
      state: { center: center.view(), tasks: [] },
    });

    expect(taskOf(center, 'keep-task')?.status).toBe('claimed');
    expect(taskOf(center, 'keep-task')?.claim?.['sessionId']).toBe('keep-session');
    expect(requeuedCount(harness.events, 'keep-task')).toBe(0);
    expect(registryOf(store)).toHaveLength(1);
    harness.close();
  });

  it('登记里 pid 死了（风重启前会话就没了）：记成「中断了」不是失联，副本留着，不自动重派', async () => {
    const store = new Map<string, string>();
    const center = createCenterService({ now: () => 1_000 });
    seedRegistry(store, 43_211);
    seedClaimedTask(center);

    const harness = await makeHarness(store, center, () => false);

    const task = taskOf(center, 'keep-task');
    expect(task?.status).toBe('open');
    expect(String(interruptedOf(center)?.reason ?? '')).toContain('风重启时发现会话进程已经没了');
    expect(task?.claim).toBeNull();
    expect(
      center
        .view()
        .events.filter((item) => item.taskId === 'keep-task' && item.kind === 'process_exited'),
    ).toHaveLength(0);
    expect(acpStartsOf(harness.events, 'keep-session')).toBe(0);
    expect(registryOf(store)).toEqual([]);
    harness.close();
  });

  it('起会话时写进登记，会话结束后删掉', async () => {
    const store = new Map<string, string>();
    const center = createCenterService({ now: () => 1_000 });
    const harness = await makeHarness(store, center, () => true);

    await harness.dispatch({
      taskId: 'write-task',
      sessionId: 'write-session',
      memberId: 'member-b',
      title: '任务 write',
      text: '把 write 改好',
      pid: 54_321,
    });

    const rows = registryOf(store);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      taskId: 'write-task',
      memberId: 'member-b',
      sessionId: 'write-session',
      pid: 54_321,
    });
    expect(typeof rows[0]?.['startedAt']).toBe('number');

    await harness.emit(ACP_STATE_EVENT, {
      sessionId: 'write-session',
      memberId: 'member-b',
      status: 'closed',
    });

    expect(registryOf(store)).toEqual([]);
    harness.close();
  });

  it('没登录退出照失联走，带上退出原因和最后几行输出', async () => {
    const store = new Map<string, string>();
    const center = createCenterService({ now: () => 1_000 });
    seedRegistry(store, 43_211);
    center.publish(
      { role: 'scheduler' },
      {
        id: 'keep-task',
        title: '任务 keep',
        goal: '把 keep 改好',
        readOnly: false,
        writeScope: ['*'],
        steps: ['按任务卡做'],
        verify: '跑单测',
      },
    );
    center.claim(
      { role: 'dispatcher' },
      { taskId: 'keep-task', memberId: 'member-a', sessionId: 'keep-session' },
    );

    const harness = await makeHarness(store, center, () => true);
    await harness.emit(ACP_STATE_EVENT, {
      sessionId: 'keep-session',
      memberId: 'member-a',
      status: 'closed',
      error: '没登录',
      state: {
        conversation: [
          { role: 'assistant', content: [{ type: 'text', text: '还在改文件' }] },
          { role: 'assistant', content: [{ type: 'text', text: '进程崩了\n最后一行' }] },
        ],
      },
    });

    expect(taskOf(center, 'keep-task')?.status).toBe('lost');
    const exited = center
      .view()
      .events.filter((item) => item.taskId === 'keep-task' && item.kind === 'process_exited');
    expect(exited).toHaveLength(1);
    expect(String(exited[0]?.text ?? '')).toContain('没登录');
    expect(String(exited[0]?.text ?? '')).toContain('最后一行');
    expect(registryOf(store)).toEqual([]);
    harness.close();
  });

  it('已经交回的任务，会话关闭不再报进程退出', async () => {
    const store = new Map<string, string>();
    const center = createCenterService({ now: () => 1_000 });
    seedRegistry(store, 43_211);
    center.publish(
      { role: 'scheduler' },
      {
        id: 'keep-task',
        title: '任务 keep',
        goal: '把 keep 改好',
        readOnly: false,
        writeScope: ['*'],
        steps: ['按任务卡做'],
        verify: '跑单测',
      },
    );
    center.claim(
      { role: 'dispatcher' },
      { taskId: 'keep-task', memberId: 'member-a', sessionId: 'keep-session' },
    );
    center.submit(
      { role: 'dispatcher' },
      { taskId: 'keep-task', summary: '做完了', changedFiles: [] },
    );

    const harness = await makeHarness(store, center, () => true);
    await harness.emit(ACP_STATE_EVENT, {
      sessionId: 'keep-session',
      memberId: 'member-a',
      status: 'closed',
      exitCode: 7,
    });

    expect(taskOf(center, 'keep-task')?.status).toBe('submitted');
    expect(
      center
        .view()
        .events.filter((item) => item.taskId === 'keep-task' && item.kind === 'process_exited'),
    ).toHaveLength(0);
    harness.close();
  });

  function seedClaimedTask(center: ReturnType<typeof createCenterService>): void {
    center.publish(
      { role: 'scheduler' },
      {
        id: 'keep-task',
        title: '任务 keep',
        goal: '把 keep 改好',
        readOnly: false,
        writeScope: ['*'],
        steps: ['按任务卡做'],
        verify: '跑单测',
      },
    );
    center.claim(
      { role: 'dispatcher' },
      { taskId: 'keep-task', memberId: 'member-a', sessionId: 'keep-session' },
    );
  }

  describe('意外退出与看门狗只报不杀', () => {
    it('启动时死 pid 记「中断了」，不自动续原会话重派', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 43_211);
      seedClaimedTask(center);

      const harness = await makeHarness(store, center, () => false);
      expect(taskOf(center, 'keep-task')?.status).toBe('open');
      expect(interruptedOf(center)).not.toBeNull();
      expect(taskOf(center, 'keep-task')?.claim).toBeNull();
      expect(acpStartsOf(harness.events, 'keep-session')).toBe(0);
      expect(noticesOfKind(harness.events, 'dispatch_exit_lost', 'keep-task')).toHaveLength(0);
      harness.close();
    });

    it('中断后上级选接着做才再派；这次会话自己崩了（不在重启、关机）照样标失联报上级', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 43_211);
      seedClaimedTask(center);

      const harness = await makeHarness(store, center, () => false);
      expect(interruptedOf(center)).not.toBeNull();
      expect(acpStartsOf(harness.events, 'keep-session')).toBe(0);
      expect(registryOf(store)).toEqual([]);

      // 上级明确放回队里（接着做）并手动重派后，会话才重新领回并登记。
      expect(center.reassign({ role: 'scheduler' }, { taskId: 'keep-task', memberId: '' }).ok).toBe(
        true,
      );
      await harness.dispatch({
        taskId: 'keep-task',
        sessionId: 'keep-session',
        memberId: 'member-a',
        title: '任务 keep',
        text: '把 keep 改好',
        pid: 43_212,
      });
      expect(taskOf(center, 'keep-task')?.status).toBe('claimed');
      expect(registryOf(store)).toHaveLength(1);
      const startsAfterManualDispatch = acpStartsOf(harness.events, 'keep-session');

      await harness.emit(ACP_STATE_EVENT, {
        sessionId: 'keep-session',
        memberId: 'member-a',
        status: 'closed',
        exitCode: 7,
      });
      expect(taskOf(center, 'keep-task')?.status).toBe('lost');
      expect(acpStartsOf(harness.events, 'keep-session')).toBe(startsAfterManualDispatch);
      const exited = center
        .view()
        .events.filter((item) => item.taskId === 'keep-task' && item.kind === 'process_exited');
      expect(exited).toHaveLength(1);
      expect(String(exited[0]?.text ?? '')).toContain('退出码 7');
      expect(noticesOfKind(harness.events, 'dispatch_exit_lost', 'keep-task')).toHaveLength(1);
      harness.close();
    });

    it('风正在关时会话关掉：记「中断了」，不标失联', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 43_211);
      seedClaimedTask(center);

      const harness = await makeHarness(store, center, (pid) => pid === 43_211);
      expect(taskOf(center, 'keep-task')?.status).toBe('claimed');
      await harness.emit('shutdown/prepare', { requestId: 'r1' });
      await harness.emit(ACP_STATE_EVENT, {
        sessionId: 'keep-session',
        memberId: 'member-a',
        status: 'closed',
        exitCode: 1,
      });
      const task = taskOf(center, 'keep-task');
      expect(task?.status).toBe('open');
      expect(interruptedOf(center)).not.toBeNull();
      expect(noticesOfKind(harness.events, 'dispatch_exit_lost', 'keep-task')).toHaveLength(0);
      harness.close();
    });

    it('hung 时绝不杀进程也不自动重派，保留现场并写 watchAlert 报上级', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 43_211);
      seedClaimedTask(center);
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
      try {
        const harness = await makeHarness(store, center, () => true);
        const view = center.view();
        await harness.emit(BOARD_STATE_EVENT, {
          pluginId: 'task-board',
          state: {
            center: {
              ...view,
              events: [
                ...view.events,
                {
                  taskId: 'keep-task',
                  actor: '系统',
                  kind: 'hung',
                  text: '90 秒没报平安，疑似卡死',
                  at: 2_000,
                },
              ],
            },
            tasks: [],
          },
        });

        expect(kill).toHaveBeenCalledTimes(0);
        expect(taskOf(center, 'keep-task')?.status).toBe('claimed');
        expect(taskOf(center, 'keep-task')?.claim?.['sessionId']).toBe('keep-session');
        expect(taskOf(center, 'keep-task')?.claim?.['watchAlert']).toMatchObject({
          kind: 'hung',
          reason: 'hung',
        });
        expect(noticesOfKind(harness.events, 'watch_alert', 'keep-task')).toHaveLength(1);
        expect(acpStartsOf(harness.events, 'keep-session')).toBe(0);
        expect(registryOf(store)).toHaveLength(1);
        harness.close();
      } finally {
        kill.mockRestore();
      }
    });

    it('hung 时不杀进程且登记保留，直到会话真正关闭才清登记', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 43_211);
      seedClaimedTask(center);
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
      try {
        const harness = await makeHarness(store, center, () => true);
        const view = center.view();
        await harness.emit(BOARD_STATE_EVENT, {
          pluginId: 'task-board',
          state: {
            center: {
              ...view,
              events: [
                ...view.events,
                {
                  taskId: 'keep-task',
                  actor: '系统',
                  kind: 'hung',
                  text: '90 秒没报平安，疑似卡死',
                  at: 2_000,
                },
              ],
            },
            tasks: [],
          },
        });
        expect(kill).toHaveBeenCalledTimes(0);
        expect(noticesOfKind(harness.events, 'watch_alert', 'keep-task')).toHaveLength(1);
        expect(registryOf(store)).toHaveLength(1);

        // 会话真正关闭帧到达后，登记同步清掉并按进程退出标失联。
        await harness.emit(ACP_STATE_EVENT, {
          sessionId: 'keep-session',
          memberId: 'member-a',
          status: 'closed',
        });
        expect(registryOf(store)).toEqual([]);
        expect(taskOf(center, 'keep-task')?.status).toBe('lost');
        harness.close();
      } finally {
        kill.mockRestore();
      }
    });

    it('意外退出直接标失联并通知上级，不再自动续原会话重派', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 43_211);
      seedClaimedTask(center);

      const harness = await makeHarness(store, center, () => true);
      await harness.emit(ACP_STATE_EVENT, {
        sessionId: 'keep-session',
        memberId: 'member-a',
        status: 'closed',
        exitCode: 7,
      });

      expect(taskOf(center, 'keep-task')?.status).toBe('lost');
      expect(taskOf(center, 'keep-task')?.claim).toBeNull();
      expect(acpStartsOf(harness.events, 'keep-session')).toBe(0);
      const notices = noticesOfKind(harness.events, 'dispatch_exit_lost', 'keep-task');
      expect(notices).toHaveLength(1);
      expect(notices[0]?.payload['message']).toEqual(expect.stringContaining('退出码 7'));
      expect(registryOf(store)).toEqual([]);
      harness.close();
    });

    it('意外退出标失联后不再自动重派，重复关闭帧不会误标卡住或重复报警', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 43_211);
      seedClaimedTask(center);

      const harness = await makeHarness(store, center, () => true);
      await harness.emit(ACP_STATE_EVENT, {
        sessionId: 'keep-session',
        memberId: 'member-a',
        status: 'closed',
        exitCode: 7,
      });
      expect(taskOf(center, 'keep-task')?.status).toBe('lost');

      // 滞后的重复关闭帧到达：登记已清、任务已标失联，不重复报退出也不误标卡住。
      await harness.emit(ACP_STATE_EVENT, {
        sessionId: 'keep-session',
        memberId: 'member-a',
        status: 'closed',
        exitCode: 9,
      });

      expect(taskOf(center, 'keep-task')?.status).toBe('lost');
      expect(acpStartsOf(harness.events, 'keep-session')).toBe(0);
      const exited = center
        .view()
        .events.filter((item) => item.taskId === 'keep-task' && item.kind === 'process_exited');
      expect(exited).toHaveLength(1);
      expect(String(exited[0]?.text ?? '')).toContain('退出码 7');
      expect(noticesOfKind(harness.events, 'dispatch_exit_lost', 'keep-task')).toHaveLength(1);
      harness.close();
    });

    it('额度用完不算意外，照失联走不重派', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 43_211);
      seedClaimedTask(center);

      const harness = await makeHarness(store, center, () => true);
      await harness.emit(ACP_STATE_EVENT, {
        sessionId: 'keep-session',
        memberId: 'member-a',
        status: 'closed',
        error: '额度用完',
      });

      expect(taskOf(center, 'keep-task')?.status).toBe('lost');
      expect(acpStartsOf(harness.events, 'keep-session')).toBe(0);
      harness.close();
    });
  });

  describe('没有 pid 的成员会话判活', () => {
    function seedPendingTask(center: ReturnType<typeof createCenterService>): void {
      center.publish(
        { role: 'scheduler' },
        {
          id: 'keep-task',
          title: '任务 keep',
          goal: '把 keep 改好',
          readOnly: false,
          writeScope: ['*'],
          steps: ['按任务卡做'],
          verify: '跑单测',
        },
      );
      center.claim(
        { role: 'dispatcher' },
        { taskId: 'keep-task', memberId: 'marvis', sessionId: 'keep-session' },
      );
    }

    function exitedEvents(center: ReturnType<typeof createCenterService>): unknown[] {
      return center
        .view()
        .events.filter((item) => item.taskId === 'keep-task' && item.kind === 'process_exited');
    }

    it('pid 0 重启不判死，成员回帧说在跑就接着算', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 0);
      seedPendingTask(center);

      const harness = await makeHarness(store, center, () => false, { probeTimeoutMs: 10 });

      // 认不出 pid 不等于会话没了：不报进程退出、不重排，登记先留着等成员回话。
      expect(exitedEvents(center)).toHaveLength(0);
      expect(taskOf(center, 'keep-task')?.status).toBe('claimed');
      expect(registryOf(store)).toHaveLength(1);

      // Marvis 回帧说这个对话还开着：登记不收口，接着算在跑。
      await harness.emit(ACP_STATE_EVENT, {
        sessionId: 'keep-session',
        memberId: 'marvis',
        status: 'running',
      });
      await waitFor(30);

      expect(registryOf(store)[0]?.['status']).toBeUndefined();
      expect(harness.runningSessions()).toContainEqual(
        expect.objectContaining({ sessionId: 'keep-session' }),
      );
      expect(taskOf(center, 'keep-task')?.status).toBe('claimed');
      harness.close();
    });

    it('成员不回话：超时会话收 closed，但任务保持 claimed 并报 session_silent 预警等待上级', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 0);
      seedPendingTask(center);

      const harness = await makeHarness(store, center, () => false, { probeTimeoutMs: 10 });
      await waitFor(40);

      expect(registryOf(store)[0]?.['status']).toBe('closed');
      expect(harness.runningSessions()).toContainEqual(
        expect.objectContaining({ sessionId: 'keep-session', status: 'closed' }),
      );
      expect(taskOf(center, 'keep-task')?.status).toBe('claimed');
      expect(taskOf(center, 'keep-task')?.claim?.['sessionId']).toBe('keep-session');
      expect(taskOf(center, 'keep-task')?.claim?.['watchAlert']).toMatchObject({
        kind: 'session_silent',
        reason: 'session_silent',
      });
      expect(
        center
          .view()
          .events.some((item) => item.taskId === 'keep-task' && item.kind === 'watch_alert'),
      ).toBe(true);
      expect(exitedEvents(center)).toHaveLength(0);
      harness.close();
    });
  });

  describe('会话彻底删掉后清登记', () => {
    function sessionDeletedEvent(sessionId: string): Record<string, unknown> {
      return {
        type: GROUPS_SESSION_DELETED_EVENT,
        pluginId: 'groups',
        sessionId,
        memberIds: ['member-a'],
      };
    }

    it('会话已删事件到了就把这条从登记里去掉并落盘', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 43_211);
      const harness = await makeHarness(store, center, (pid) => pid === 43_211);
      expect(registryOf(store)).toHaveLength(1);

      await harness.emit(GROUPS_SESSION_DELETED_EVENT, sessionDeletedEvent('keep-session'));

      expect(registryOf(store)).toEqual([]);
      harness.close();
    });

    it('会话已删就把在跑表那行收 closed，名额当场还回去', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 43_211);
      const harness = await makeHarness(store, center, (pid) => pid === 43_211);
      expect(harness.runningSessions()).toEqual([
        expect.objectContaining({ sessionId: 'keep-session', memberId: 'member-a' }),
      ]);

      await harness.emit(GROUPS_SESSION_DELETED_EVENT, sessionDeletedEvent('keep-session'));

      expect(harness.runningSessions()).toEqual([
        expect.objectContaining({
          sessionId: 'keep-session',
          memberId: 'member-a',
          status: 'closed',
        }),
      ]);
      const health = createMembersHealth({
        pluginDataDir: DATA_DIR,
        state: { runningSessions: harness.runningSessions() },
      });
      expect(health.runningCountsByMember()).toEqual({});
      harness.close();
    });

    it('删的是别的会话，登记里这条留着', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 43_211);
      const harness = await makeHarness(store, center, (pid) => pid === 43_211);

      await harness.emit(GROUPS_SESSION_DELETED_EVENT, sessionDeletedEvent('other-session'));

      expect(registryOf(store)).toHaveLength(1);
      expect(registryOf(store)[0]?.['sessionId']).toBe('keep-session');
      harness.close();
    });

    it('插件关掉后取消订阅，再来事件也不动登记', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 43_211);
      const harness = await makeHarness(store, center, (pid) => pid === 43_211);

      harness.close();
      await harness.emit(GROUPS_SESSION_DELETED_EVENT, sessionDeletedEvent('keep-session'));

      expect(registryOf(store)).toHaveLength(1);
    });
  });
});

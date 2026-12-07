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

  it('登记里 pid 死了当场报任务中心进程退出，再续原会话重派一次', async () => {
    const store = new Map<string, string>();
    const center = createCenterService({ now: () => 1_000 });
    seedRegistry(store, 43_211);
    seedClaimedTask(center);

    const harness = await makeHarness(store, center, () => false);

    const exited = center
      .view()
      .events.filter((item) => item.taskId === 'keep-task' && item.kind === 'process_exited');
    expect(exited).toHaveLength(1);
    expect(String(exited[0]?.text ?? '')).toContain('派活程序重启时发现会话进程已经没了');

    // 启动时重排：任务回到在做、会话编号不变，接着原会话起一次。
    expect(taskOf(center, 'keep-task')?.status).toBe('claimed');
    expect(taskOf(center, 'keep-task')?.claim?.['sessionId']).toBe('keep-session');
    expect(
      harness.events.filter(
        (item) =>
          item.event === 'acp/command' &&
          item.payload['op'] === 'start' &&
          item.payload['sessionId'] === 'keep-session',
      ),
    ).toHaveLength(1);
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

  /** 派活接着原会话重派时，会给同一个会话编号发 acp/command start。 */
  function acpStartsOf(events: HarnessEvent[], sessionId: string): number {
    return events.filter(
      (item) =>
        item.event === 'acp/command' &&
        item.payload['op'] === 'start' &&
        item.payload['sessionId'] === sessionId,
    ).length;
  }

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

  describe('意外退出接着原会话', () => {
    it('启动时死 pid 第一次自动重派，续原会话编号', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 43_211);
      seedClaimedTask(center);

      const harness = await makeHarness(store, center, () => false);
      expect(taskOf(center, 'keep-task')?.status).toBe('claimed');
      expect(taskOf(center, 'keep-task')?.claim?.['sessionId']).toBe('keep-session');
      expect(acpStartsOf(harness.events, 'keep-session')).toBe(1);
      harness.close();
    });

    it('同一件之前已意外断过一次的这次标卡住', async () => {
      const store = new Map<string, string>();
      const center = createCenterService({ now: () => 1_000 });
      seedRegistry(store, 43_211);
      seedClaimedTask(center);

      const harness = await makeHarness(store, center, () => false);
      expect(taskOf(center, 'keep-task')?.status).toBe('claimed');

      // 启动重派是异步的：等原会话重新登记、起会话帧出去，再报第二次退出。
      for (let i = 0; i < 50; i += 1) {
        if (registryOf(store).length > 0 && acpStartsOf(harness.events, 'keep-session') > 0) break;
        await waitFor(1);
      }
      expect(registryOf(store)).toHaveLength(1);
      expect(acpStartsOf(harness.events, 'keep-session')).toBe(1);

      // 第一次启动对账算一次意外断；这回会话又崩了，第二次标卡住。
      await harness.emit(ACP_STATE_EVENT, {
        sessionId: 'keep-session',
        memberId: 'member-a',
        status: 'closed',
        exitCode: 7,
      });
      const task = taskOf(center, 'keep-task');
      expect(task?.status).toBe('stuck');
      const rawReason = (task as unknown as Record<string, unknown> | undefined)?.['stuckReason'];
      const reason = typeof rawReason === 'string' ? rawReason : '';
      expect(reason).toContain('派活程序重启时发现会话进程已经没了');
      expect(reason).toContain('退出码 7');
      harness.close();
    });

    it('hung 时只结束登记里这个 pid，再按进程退出接着原会话重派', async () => {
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

        expect(kill).toHaveBeenCalledTimes(1);
        expect(kill).toHaveBeenCalledWith(43_211, 'SIGTERM');
        expect(taskOf(center, 'keep-task')?.status).toBe('claimed');
        expect(taskOf(center, 'keep-task')?.claim?.['sessionId']).toBe('keep-session');
        expect(acpStartsOf(harness.events, 'keep-session')).toBe(1);
        harness.close();
      } finally {
        kill.mockRestore();
      }
    });

    it('卡死结束会话后登记同步清掉，不再算在跑', async () => {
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
        expect(kill).toHaveBeenCalledWith(43_211, 'SIGTERM');

        // 本程序结束进程后会话关闭帧到了：登记要跟着清掉，别留着下次启动又认成在跑。
        await harness.emit(ACP_STATE_EVENT, {
          sessionId: 'keep-session',
          memberId: 'member-a',
          status: 'closed',
        });
        expect(registryOf(store)).toEqual([]);
        harness.close();
      } finally {
        kill.mockRestore();
      }
    });

    it('第一次意外退出自动重派，续原会话编号', async () => {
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

      expect(taskOf(center, 'keep-task')?.status).toBe('claimed');
      expect(taskOf(center, 'keep-task')?.claim?.['sessionId']).toBe('keep-session');
      expect(acpStartsOf(harness.events, 'keep-session')).toBe(1);
      harness.close();
    });

    it('同一件第二次意外退出标卡住，原因写两次退出', async () => {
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
      expect(taskOf(center, 'keep-task')?.status).toBe('claimed');

      await harness.emit(ACP_STATE_EVENT, {
        sessionId: 'keep-session',
        memberId: 'member-a',
        status: 'closed',
        exitCode: 9,
      });

      const task = taskOf(center, 'keep-task');
      expect(task?.status).toBe('stuck');
      const rawReason = (task as unknown as Record<string, unknown> | undefined)?.['stuckReason'];
      const reason = typeof rawReason === 'string' ? rawReason : '';
      expect(reason).toContain('退出码 7');
      expect(reason).toContain('退出码 9');
      expect(acpStartsOf(harness.events, 'keep-session')).toBe(1);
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

    it('成员不回话：超时收 closed 并把任务放回队里', async () => {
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
      expect(taskOf(center, 'keep-task')?.status).toBe('open');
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

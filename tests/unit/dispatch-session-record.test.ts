import { describe, expect, it } from 'vitest';
import { DISPATCH_SESSION_RECORD_EVENT, parseDispatchSessionRecordEvent } from '@feng/contracts';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const WORKTREE_PATH = '/work/tree-1';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

interface Harness {
  readonly events: HarnessEvent[];
  command(payload: Record<string, unknown>): Promise<void>;
  close(): void;
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function makeHarness(): Promise<Harness> {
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
        readText: () => Promise.resolve(''),
        writeTextAtomic: () => Promise.resolve(),
        exists: () => true,
      };
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    'worktrees:store': {
      list: () => [],
      getById: (id: string) => (id === 'wt-1' ? { id, worktreePath: WORKTREE_PATH } : null),
      getByTask: () => null,
    },
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: (run: () => void, ms: number) => {
        const handle = globalThis.setTimeout(run, ms);
        return { dispose: () => globalThis.clearTimeout(handle) };
      },
    },
  };
  await applyDispatch(ctx, resources);
  return {
    events,
    async command(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler(payload);
      }
      await settle();
    },
    close() {
      for (const stop of cleanups.splice(0)) stop();
    },
  };
}

function records(harness: Harness): Record<string, unknown>[] {
  return harness.events
    .filter((item) => item.event === DISPATCH_SESSION_RECORD_EVENT)
    .map((item) => item.payload);
}

describe('派活开会话时发 dispatch/session-record', () => {
  it('群会话点名派活：一条记录带上成员、会话、群会话、任务与时刻', async () => {
    const harness = await makeHarness();

    await harness.command({
      op: 'groupMessage',
      groupId: 'group-1',
      sessionId: 'group-session-1',
      memberId: 'member-main',
      text: '@member-b 做件事',
      members: [{ id: 'member-b', name: '帮手' }],
      pid: 11_111,
    });

    const sent = records(harness);
    expect(sent).toHaveLength(1);
    const parsed = parseDispatchSessionRecordEvent(sent[0]);
    expect(parsed).not.toBeNull();
    expect(parsed).toMatchObject({
      memberId: 'member-b',
      sessionId: 'group-session-1-member-b',
      groupSessionId: 'group-session-1',
      cwd: '',
    });
    expect(String(parsed?.taskId)).toMatch(/^m18-group-1-/);
    expect(typeof parsed?.at).toBe('number');
    harness.close();
  });

  it('按任务派活：工作目录取这件活的 cwd，拿不到群会话号时写空串', async () => {
    const harness = await makeHarness();

    await harness.command({
      op: 'dispatch',
      taskId: 'task-wt-1',
      sessionId: 'session-wt-1',
      memberId: 'member-b',
      title: '工作副本任务',
      text: '检查工作副本',
      worktree: 'wt-1',
      pid: 22_222,
    });

    const sent = records(harness);
    expect(sent).toHaveLength(1);
    expect(parseDispatchSessionRecordEvent(sent[0])).toMatchObject({
      memberId: 'member-b',
      sessionId: 'session-wt-1',
      groupSessionId: '',
      taskId: 'task-wt-1',
      cwd: WORKTREE_PATH,
    });
    harness.close();
  });
});

describe('parseDispatchSessionRecordEvent', () => {
  const valid = {
    type: DISPATCH_SESSION_RECORD_EVENT,
    pluginId: 'dispatch',
    memberId: 'member-b',
    sessionId: 'group-session-1-member-b',
    groupSessionId: 'group-session-1',
    taskId: 'task-1',
    cwd: 'D:/work',
    at: 1_700_000_000_000,
  };

  it('字段齐全时原样解析', () => {
    expect(parseDispatchSessionRecordEvent(valid)).toEqual(valid);
  });

  it('缺字段或字段类型不对回 null', () => {
    expect(parseDispatchSessionRecordEvent({})).toBeNull();
    expect(parseDispatchSessionRecordEvent({ ...valid, sessionId: undefined })).toBeNull();
    expect(parseDispatchSessionRecordEvent({ ...valid, memberId: '' })).toBeNull();
    expect(parseDispatchSessionRecordEvent({ ...valid, groupSessionId: undefined })).toBeNull();
    expect(parseDispatchSessionRecordEvent({ ...valid, taskId: undefined })).toBeNull();
    expect(parseDispatchSessionRecordEvent({ ...valid, cwd: undefined })).toBeNull();
    expect(parseDispatchSessionRecordEvent({ ...valid, at: undefined })).toBeNull();
    expect(parseDispatchSessionRecordEvent({ ...valid, at: 'now' })).toBeNull();
    expect(parseDispatchSessionRecordEvent({ ...valid, type: 'dispatch/other' })).toBeNull();
    expect(parseDispatchSessionRecordEvent({ ...valid, pluginId: '' })).toBeNull();
  });
});

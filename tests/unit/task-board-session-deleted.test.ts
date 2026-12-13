import { describe, expect, it } from 'vitest';
import type { CenterTask } from '../../plugins/task-board/center.mjs';

const serverUrl = new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href;
const { default: applyServer } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const GROUPS_SESSION_DELETED_EVENT = 'groups/session-deleted';
const TASK_BOARD_STATE_EVENT = 'task-board/state';

/** 造一件中心任务的快照：状态机要用的字段给全，够 center-service 载入就行。 */
function record(
  id: string,
  status: CenterTask['status'],
  extra: Partial<CenterTask> = {},
): CenterTask {
  return {
    id,
    parentId: '',
    title: `任务 ${id}`,
    goal: `做完 ${id}`,
    repoPath: '',
    writeScope: [],
    readOnly: false,
    steps: [`改 ${id}`],
    verify: '跑相关单测',
    stopWhen: '',
    notes: '',
    dependsOn: [],
    order: 1,
    pinnedMember: '',
    sessionPolicy: 'auto',
    taskType: '功能',
    version: 0,
    versionNote: '',
    attempt: 0,
    failures: [],
    claim: null,
    lastMemberId: '',
    lastSessionId: '',
    submission: null,
    review: null,
    stuckReason: '',
    cancelReason: '',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    startedAt: null,
    finishedAt: null,
    segmentStartedAt: null,
    activeMs: 0,
    usage: {
      input: 0,
      contextSize: 0,
      cost: 0,
      currency: '',
      tokenReported: false,
      costReported: false,
      estimated: false,
    },
    status,
    ...extra,
  };
}

/** 造一件被某个会话领走、正在做的件。 */
function claimedBy(id: string, sessionId: string): CenterTask {
  return record(id, 'claimed', {
    claim: {
      memberId: 'feng',
      sessionId,
      claimEpoch: 1,
      version: 0,
      claimedAt: 1_700_000_000_000,
      leaseUntil: 1_700_000_000_000 + 600_000,
      model: '',
      worktreePath: '',
    },
    lastMemberId: 'feng',
    lastSessionId: sessionId,
  });
}

type Handler = (payload: unknown) => void;

interface EmittedState {
  state: {
    center: {
      tasks: { id: string; status: string; claim: Record<string, unknown> | null }[];
    };
  };
}

interface Harness {
  handler: Handler;
  states: EmittedState[];
}

/** 起插件，存档里放给定的中心件；会话删除事件从 groups/session-deleted 那条接线走。 */
function setupServer(tasks: CenterTask[]): Harness {
  const states: EmittedState[] = [];
  let handler: Handler = () => undefined;
  const ctx = {
    on(event: string, listener: Handler) {
      if (event === GROUPS_SESSION_DELETED_EVENT) handler = listener;
      return () => undefined;
    },
    emit(event: string, payload: Record<string, unknown>) {
      if (event === TASK_BOARD_STATE_EVENT) states.push(payload as unknown as EmittedState);
    },
    effect(fn: () => (() => void) | void) {
      fn();
    },
    fs: () => undefined,
    'settings:service': { all: () => ({ values: {} }) },
    'task-center:store': {
      load: () => ({ meta: null, tasks, skipped: [] }),
      recentEvents: () => [],
      save: () => undefined,
    },
  };
  const resources = {
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: () => ({ dispose: () => undefined }),
    },
  };
  void applyServer(ctx, resources);
  return { handler: (payload) => handler(payload), states };
}

function statusOf(h: Harness, taskId: string): string | undefined {
  return h.states.at(-1)!.state.center.tasks.find((task) => task.id === taskId)?.status;
}

function claimOf(h: Harness, taskId: string): Record<string, unknown> | null | undefined {
  return h.states.at(-1)!.state.center.tasks.find((task) => task.id === taskId)?.claim ?? null;
}

describe('任务中心：会话被删掉时收回它认领的件', () => {
  it('删掉会话后，它认领的件不再是 claimed，别的会话的件不动', () => {
    const h = setupServer([claimedBy('t-a', 's-a'), claimedBy('t-b', 's-b')]);
    expect(statusOf(h, 't-a')).toBe('claimed');
    expect(statusOf(h, 't-b')).toBe('claimed');

    h.handler({
      type: GROUPS_SESSION_DELETED_EVENT,
      pluginId: 'groups',
      sessionId: 's-a',
      memberIds: ['feng'],
    });

    // 被删会话认领的那件：不再是在做，放回队里，领取记录清掉。
    expect(statusOf(h, 't-a')).toBe('open');
    expect(claimOf(h, 't-a')).toBeNull();
    // 别的会话在做的件：不受这个事件影响。
    expect(statusOf(h, 't-b')).toBe('claimed');
    expect(claimOf(h, 't-b')).toMatchObject({ sessionId: 's-b' });
  });

  it('删掉的会话没有在做的件时，什么都不动', () => {
    const h = setupServer([claimedBy('t-c', 's-c')]);
    expect(statusOf(h, 't-c')).toBe('claimed');

    h.handler({
      type: GROUPS_SESSION_DELETED_EVENT,
      pluginId: 'groups',
      sessionId: 's-none',
      memberIds: ['feng'],
    });

    expect(statusOf(h, 't-c')).toBe('claimed');
    expect(claimOf(h, 't-c')).toMatchObject({ sessionId: 's-c' });
  });

  it('事件解析不出来时，什么都不动', () => {
    const h = setupServer([claimedBy('t-d', 's-d')]);
    expect(statusOf(h, 't-d')).toBe('claimed');

    h.handler({ type: '别的事件', pluginId: 'groups' });

    expect(statusOf(h, 't-d')).toBe('claimed');
  });
});

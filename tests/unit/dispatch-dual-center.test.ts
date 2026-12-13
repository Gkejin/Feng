import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const DISPATCH_COMMAND_EVENT = 'dispatch/command';
const TASK_BOARD_COMMAND_EVENT = 'task-board/command';
const WORKTREES_STATE_EVENT = 'worktrees/state';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

interface CenterTask {
  readonly id: string;
  readonly title: string;
  readonly notes: string;
  readonly status: string;
  readonly parentId: string;
  readonly container: boolean;
  readonly pinnedMember: string;
  readonly proposal?: { by: string; at: number };
}

interface Harness {
  readonly events: HarnessEvent[];
  dispatch(payload: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  tasks(): CenterTask[];
}

async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  const center = createCenterService({ now: () => 1_000 });
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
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
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    'task-board:center': center,
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  };
  await applyDispatch(ctx, resources);
  return {
    events,
    async dispatch(payload) {
      for (const handler of [...(listeners.get(DISPATCH_COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dualDispatch', ...payload });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    tasks() {
      return center.view().tasks as CenterTask[];
    },
  };
}

function diffFrame(taskId: string, stat: string): Record<string, unknown> {
  return {
    type: WORKTREES_STATE_EVENT,
    pluginId: 'worktrees',
    state: {
      rows: [],
      op: 'diff',
      errors: [],
      merge: {
        taskId,
        targetBranch: 'main',
        branch: `b-${taskId}`,
        clean: true,
        tree: '',
        conflicts: [],
        stat,
        files: ['src/report.md'],
      },
    },
  };
}

describe('双方案派活写进任务中心', () => {
  it('派出后中心有父件和两个子件，子件挂父件且都标在做', async () => {
    const harness = await makeHarness();

    await harness.dispatch({
      taskId: 'dual-1',
      memberIds: ['claude', 'codex'],
      repoPath: 'C:\\repo',
      targetBranch: 'main',
      title: '整理同一份报告',
      text: '两家各自整理一版报告',
    });

    const tasks = harness.tasks();
    expect(tasks).toHaveLength(3);
    const parent = tasks.find((item) => item.id === 'dual-1');
    expect(parent).toMatchObject({
      title: '整理同一份报告',
      container: true,
      parentId: '',
    });
    expect(parent?.proposal).toBeDefined();
    for (const [memberId, index] of [
      ['claude', 0],
      ['codex', 1],
    ] as const) {
      const child = tasks.find((item) => item.id === `dual-1-${memberId}`);
      expect(child).toMatchObject({
        title: `【双方案】整理同一份报告 · ${memberId} 的方案`,
        parentId: 'dual-1',
        status: 'claimed',
        pinnedMember: memberId,
      });
      void index;
    }
    // 旧队列照写，不因为双写而删掉。
    expect(
      harness.events.filter(
        (item) => item.event === TASK_BOARD_COMMAND_EVENT && item.payload['op'] === 'queue',
      ),
    ).toHaveLength(1);
  });

  it('两份都交回后父件记下两份方案摘要，仍挂着等拍板的 proposal', async () => {
    const harness = await makeHarness();
    await harness.dispatch({
      taskId: 'dual-2',
      memberIds: ['claude', 'codex'],
      repoPath: 'C:\\repo',
      targetBranch: 'main',
      title: '整理同一份报告',
      text: '两家各自整理一版报告',
    });
    await harness.dispatch({
      op: 'compareDualPlans',
      taskId: 'dual-2',
    });

    await harness.emit(
      WORKTREES_STATE_EVENT,
      diffFrame('dual-2-claude', ' src/report.md | 8 +++++---'),
    );
    await harness.emit(WORKTREES_STATE_EVENT, diffFrame('dual-2-codex', ' src/report.md | 4 ++--'));

    const parent = harness.tasks().find((item) => item.id === 'dual-2');
    expect(parent?.proposal).toBeDefined();
    expect(parent?.notes).toContain('claude');
    expect(parent?.notes).toContain('codex');
    expect(parent?.notes).toContain('8 +++++---');
    expect(parent?.notes).toContain('4 ++--');
    expect(
      harness.events.some(
        (item) => item.event === TASK_BOARD_COMMAND_EVENT && item.payload['op'] === 'decision',
      ),
    ).toBe(true);
  });
});

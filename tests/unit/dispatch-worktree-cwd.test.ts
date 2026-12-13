import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ACP_COMMAND_EVENT = 'acp/command';
const NOTICE_EVENT = 'dispatch/notice';
const WORKTREE_PATH = fileURLToPath(new URL('../../plugins', import.meta.url));

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

interface Harness {
  readonly events: HarnessEvent[];
  dispatchWithWorktree(worktree: string): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function makeWorktreeStore(found: boolean): Record<string, unknown> {
  return {
    list: () => [],
    getById: (id: string) => (found && id === 'wt-1' ? { id, worktreePath: WORKTREE_PATH } : null),
    getByTask: () => null,
  };
}

async function makeHarness(store: Record<string, unknown>): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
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
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    'worktrees:store': store,
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  };
  await applyDispatch(ctx, resources);
  return {
    events,
    async dispatchWithWorktree(worktree: string): Promise<void> {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({
          op: 'dispatch',
          taskId: 'task-wt-1',
          sessionId: 'session-wt-1',
          memberId: 'fake-member',
          title: '工作副本任务',
          text: '检查工作副本',
          worktree,
        });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
  };
}

function acpStartPayloads(harness: Harness): Record<string, unknown>[] {
  return harness.events
    .filter(
      (item) =>
        item.event === ACP_COMMAND_EVENT &&
        isRecord(item.payload) &&
        item.payload['op'] === 'start',
    )
    .map((item) => item.payload);
}

describe('dispatch/server 工作副本作为会话 cwd', () => {
  it('带工作副本派活时，驱动收到的 cwd 是副本路径', async () => {
    const harness = await makeHarness(makeWorktreeStore(true));

    await harness.dispatchWithWorktree('wt-1');

    const starts = acpStartPayloads(harness);
    expect(starts.length).toBe(1);
    expect(starts[0]?.['cwd']).toBe(WORKTREE_PATH);
  });

  it('工作副本不存在时不派活，并给出中文提示', async () => {
    const harness = await makeHarness(makeWorktreeStore(false));

    await harness.dispatchWithWorktree('missing-wt');

    expect(acpStartPayloads(harness).length).toBe(0);
    const notices = harness.events.filter((item) => item.event === NOTICE_EVENT);
    expect(notices.some((item) => textOf(item.payload['message']).includes('找不到工作副本'))).toBe(
      true,
    );
  });
});

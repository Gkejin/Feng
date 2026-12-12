import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 同一笔派活只认一次：任务中心 MCP 的 dispatch_task 超时后，调用方照回包带同一个请求号重发，
 * 这件可能已经在跑或已经排着——不能再起第二条会话（t2197 复审）。
 * 没带请求号的老调用方照旧每次都派。
 */
const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ACP_COMMAND_EVENT = 'acp/command';
const NOTICE_EVENT = 'dispatch/notice';
const WORKTREE_PATH = fileURLToPath(new URL('../../plugins', import.meta.url));

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function makeHarness() {
  const listeners = new Map<string, Listener[]>();
  const prompts: Record<string, unknown>[] = [];
  const notices: Record<string, unknown>[] = [];
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (event === ACP_COMMAND_EVENT && isRecord(payload) && payload['op'] === 'prompt') {
        prompts.push(payload);
      }
      if (event === NOTICE_EVENT && isRecord(payload)) notices.push(payload);
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), handler]);
      return () => undefined;
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    'worktrees:store': {
      list: () => [],
      getById: (id: string) => (id === 'wt-1' ? { id, worktreePath: WORKTREE_PATH } : null),
      getByTask: () => null,
    },
  };
  await applyDispatch(ctx, {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  });
  return {
    prompts,
    notices,
    async dispatch(taskId: string, sessionId: string, requestId = ''): Promise<void> {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({
          op: 'dispatch',
          taskId,
          sessionId,
          memberId: 'fake-member',
          title: '整理周报',
          text: '把本周做完的列出来',
          worktree: 'wt-1',
          ...(requestId === '' ? {} : { requestId }),
        });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
  };
}

describe('同一笔派活重发：不再起第二条会话', () => {
  it('带同一个请求号发两次：只起一次会话，第二次当场认出来', async () => {
    const harness = await makeHarness();
    await harness.dispatch('task-1', 'session-1', 'mcp-dispatch-same');
    await harness.dispatch('task-1', 'session-1', 'mcp-dispatch-same');

    expect(harness.prompts).toHaveLength(1);
    const repeated = harness.notices.filter((item) => item['kind'] === 'dispatch_repeated');
    expect(repeated).toHaveLength(1);
    expect(String(repeated[0]?.['message'])).toContain('mcp-dispatch-same');
    expect(repeated[0]?.['taskId']).toBe('task-1');
  });

  it('换任务号但带同一个请求号：认的还是头一笔，不起第二条', async () => {
    const harness = await makeHarness();
    await harness.dispatch('task-1', 'session-1', 'mcp-dispatch-same');
    await harness.dispatch('task-2', 'session-2', 'mcp-dispatch-same');

    expect(harness.prompts).toHaveLength(1);
    const repeated = harness.notices.filter((item) => item['kind'] === 'dispatch_repeated');
    expect(repeated[0]?.['taskId']).toBe('task-1');
  });

  it('不同请求号各派各的；没带请求号的老调用方照旧每次都派', async () => {
    const harness = await makeHarness();
    await harness.dispatch('task-1', 'session-1', 'mcp-dispatch-a');
    await harness.dispatch('task-2', 'session-2', 'mcp-dispatch-b');
    await harness.dispatch('task-3', 'session-3');
    await harness.dispatch('task-4', 'session-4');

    expect(harness.prompts).toHaveLength(4);
    expect(harness.notices.filter((item) => item['kind'] === 'dispatch_repeated')).toHaveLength(0);
  });
});

import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MEMORY_COMPOSE_SERVICE } from '../../packages/contracts/src/index';

/**
 * 派活起新对话时，第一条换成记忆插件拼好的那段（规则、群记忆、成员私有记忆）：
 * 同一条成员会话只在头一件活带，记忆插件关着、什么都没带上或出错，都照发原话。
 */
const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ACP_COMMAND_EVENT = 'acp/command';
const WORKTREE_PATH = fileURLToPath(new URL('../../plugins', import.meta.url));

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function makeHarness(compose: unknown) {
  const listeners = new Map<string, Listener[]>();
  const prompts: Record<string, unknown>[] = [];
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (event === ACP_COMMAND_EVENT && isRecord(payload) && payload['op'] === 'prompt') {
        prompts.push(payload);
      }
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
    ...(compose === undefined ? {} : { [MEMORY_COMPOSE_SERVICE]: compose }),
  };
  await applyDispatch(ctx, {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  });
  return {
    prompts,
    async dispatch(taskId: string, sessionId: string): Promise<void> {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({
          op: 'dispatch',
          taskId,
          sessionId,
          memberId: 'fake-member',
          title: '整理周报',
          text: '把本周做完的列出来',
          worktree: 'wt-1',
        });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
  };
}

describe('派活起新对话：第一条带上规则和记忆', () => {
  it('头一件活带拼好的第一条，同一条会话后面的活照发原话，换条会话又带', async () => {
    const asked: Record<string, unknown>[] = [];
    const harness = await makeHarness({
      firstMessage(input: Record<string, unknown>) {
        asked.push(input);
        return `—— 以下是记忆仓库规则文本 ——\n先说结论\n\n${String(input['taskText'])}`;
      },
    });

    await harness.dispatch('task-1', 'session-1');
    await harness.dispatch('task-2', 'session-1');
    await harness.dispatch('task-3', 'session-2');

    expect(harness.prompts).toHaveLength(3);
    const [first, second, third] = harness.prompts;
    expect(first?.['text']).toContain('把本周做完的列出来');
    expect(first?.['firstText']).toContain('先说结论');
    expect(first?.['firstText']).toContain('把本周做完的列出来');
    expect(second?.['firstText']).toBeUndefined();
    expect(third?.['firstText']).toContain('先说结论');
    expect(asked[0]).toMatchObject({ memberId: 'fake-member' });
  });

  it('记忆插件关着、什么都没带上、出了错：都不带 firstText，照发原话', async () => {
    for (const compose of [
      undefined,
      { firstMessage: () => null },
      {
        firstMessage: () => {
          throw new Error('读不了');
        },
      },
    ]) {
      const harness = await makeHarness(compose);
      await harness.dispatch('task-1', 'session-1');
      expect(harness.prompts).toHaveLength(1);
      expect(harness.prompts[0]?.['firstText']).toBeUndefined();
      expect(harness.prompts[0]?.['text']).toContain('把本周做完的列出来');
    }
  });
});

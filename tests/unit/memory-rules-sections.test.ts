import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MEMORY_COMPOSE_SERVICE,
  MEMORY_RULES_READER_SERVICE,
  type MemoryStateEvent,
} from '../../packages/contracts/src/memory';
import { MEMORY_STORE_SERVICE } from '../../packages/store/src/index';

const { default: applyMemoryPlugin } = await import('../../plugins/memory/server/index.mjs');
const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};
const WORKTREE_PATH = fileURLToPath(new URL('../../plugins', import.meta.url));

type State = NonNullable<MemoryStateEvent['state']>;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Compose {
  firstMessage(input: Record<string, unknown>): string | null;
}

interface Harness {
  firstMessage(input: Record<string, unknown>): string | null;
  compose(option?: Record<string, unknown>): Promise<State>;
  parts(input?: Record<string, unknown>): NonNullable<State['composeParts']>;
}

interface DispatchHarness {
  prompts: Record<string, unknown>[];
  dispatch(taskId: string, sessionId: string): Promise<void>;
}

async function dispatchHarness(compose: unknown): Promise<DispatchHarness> {
  const listeners = new Map<
    string,
    ((payload: Record<string, unknown>) => void | Promise<void>)[]
  >();
  const prompts: Record<string, unknown>[] = [];
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (event === 'acp/command' && payload['op'] === 'prompt') prompts.push(payload);
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: (payload: Record<string, unknown>) => void) {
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
    [MEMORY_COMPOSE_SERVICE]: compose,
  };
  await applyDispatch(ctx, {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  });
  return {
    prompts,
    async dispatch(taskId, sessionId) {
      for (const handler of [...(listeners.get('dispatch/command') ?? [])]) {
        await handler({
          op: 'dispatch',
          taskId,
          sessionId,
          memberId: 'm1',
          title: '整理周报',
          text: TASK,
          worktree: 'wt-1',
        });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
  };
}

const TASK = '把本周做完的列出来';

async function harness(rulesText: string): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'memory-rules-sections-'));
  dirs.push(root);
  const rulesPath = join(root, '通用记忆.md');
  writeFileSync(rulesPath, rulesText, 'utf8');
  const values: Record<string, unknown> = {
    'memory.rulesPath': rulesPath,
    'memory.loadRules': true,
  };
  const states: State[] = [];
  let listener: ((payload: Record<string, unknown>) => void) | undefined;
  let service:
    | (Compose & { parts(input?: Record<string, unknown>): NonNullable<State['composeParts']> })
    | undefined;
  await applyMemoryPlugin(
    {
      [MEMORY_RULES_READER_SERVICE]: () => rulesText,
      [MEMORY_STORE_SERVICE]: { list: () => [], changes: () => [], write: () => ({ ok: true }) },
      'settings:service': { all: () => ({ values }) },
      on: (_type: string, handler: (payload: Record<string, unknown>) => void) => {
        listener = handler;
        return () => undefined;
      },
      effect: (register: () => () => void) => register(),
      emit: (_type: string, payload: Record<string, unknown>) => {
        states.push(payload['state'] as State);
      },
    },
    {
      provide(name: string, value: unknown) {
        if (name === 'compose')
          service = value as Compose & {
            parts(input?: Record<string, unknown>): NonNullable<State['composeParts']>;
          };
        return { dispose: () => undefined };
      },
    },
  );
  return {
    firstMessage: (input) => service!.firstMessage(input),
    parts: (input) => service!.parts(input),
    async compose(option = {}) {
      const requestId = 'unit-' + (states.length + 1);
      listener!({
        op: 'compose',
        requestId,
        groupId: 'g1',
        memberId: 'm1',
        taskText: TASK,
        ...option,
      });
      for (let index = 0; index < 100; index += 1) {
        const state = states.find((item) => item.requestId === requestId);
        if (state !== undefined) return state;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error('没收到 compose 回包');
    },
  };
}

const SECTIONED = [
  '# 通用记忆',
  '',
  '## 所有会话',
  '所有会话都要守的第一条',
  '### 别当成分节的三级标题',
  '',
  '## 边界',
  '所有会话都要守的边界',
  '',
  '## 置顶',
  '主助手才看的置顶规则',
  '',
  '## 按需读取',
  '主助手才看的按需规则',
  '',
  '## 压缩说明',
  '主助手才看的压缩规则',
  '',
].join('\n');
const PLAIN = '# 通用记忆\n\n没有分节的规则照样带\n';

describe('通用记忆按会话取节', () => {
  it('派活成员会话首条只带所有会话和边界，主助手对话照旧整份', async () => {
    const h = await harness(SECTIONED);
    const member = h.firstMessage({ sessionId: 'session-1', memberId: 'm1', taskText: TASK });
    expect(member).not.toBeNull();
    expect(member).toContain('所有会话都要守的第一条');
    expect(member).toContain('### 别当成分节的三级标题');
    expect(member).toContain('所有会话都要守的边界');
    expect(member).not.toContain('## 置顶');
    expect(member).not.toContain('主助手才看的置顶规则');
    expect(member).not.toContain('## 按需读取');
    expect(member).not.toContain('## 压缩说明');
    expect(member).toContain('把本周做完的列出来');

    const main = h.firstMessage({ groupId: '', memberId: 'feng', taskText: TASK });
    expect(main).toContain('## 置顶');
    expect(main).toContain('主助手才看的置顶规则');
    expect(main).toContain('## 按需读取');
    expect(main).toContain('## 压缩说明');
  });

  it('没有「所有会话」节的通用记忆，派活首条照旧整份带', async () => {
    const h = await harness(PLAIN);
    const member = h.firstMessage({ sessionId: 'session-1', memberId: 'm1', taskText: TASK });
    expect(member).toContain('没有分节的规则照样带');
    expect(member).toContain('# 通用记忆');
    expect(h.firstMessage({ groupId: '', memberId: 'feng', taskText: TASK })).toContain(
      '没有分节的规则照样带',
    );
  });

  it('派活起会话那条路首条只带两节，群聊那条路仍带整份', async () => {
    const h = await harness(SECTIONED);
    const dispatched = await dispatchHarness({
      firstMessage: (input: Record<string, unknown>) => h.firstMessage(input),
    });
    await dispatched.dispatch('task-1', 'session-1');
    const member = dispatched.prompts[0]?.['firstText'];
    expect(member).toContain('所有会话都要守的第一条');
    expect(member).toContain('所有会话都要守的边界');
    expect(member).not.toContain('主助手才看的置顶规则');
    expect(member).not.toContain('主助手才看的按需规则');
    expect(member).not.toContain('主助手才看的压缩规则');

    const group = await harness(SECTIONED);
    const groupFirst = group.firstMessage({ groupId: 'g1', memberId: 'm1', taskText: TASK });
    expect(groupFirst).toContain('主助手才看的置顶规则');
    expect(groupFirst).toContain('主助手才看的按需规则');
    expect(groupFirst).toContain('主助手才看的压缩规则');
  });

  it('parts 按实际带的节报行数：派活报两节，主助手对话报整份', async () => {
    const h = await harness(SECTIONED);
    const parts = h.parts({ sessionId: 'session-1' });
    const mainParts = h.parts();
    expect(parts.rules.loaded).toBe(true);
    expect(parts.rules.lines).toBe(6);
    expect(mainParts.rules.lines).toBe(17);
  });
});

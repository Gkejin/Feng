import { describe, expect, it, vi } from 'vitest';

const commandsUrl = new URL('../../plugins/knowledge/server/commands.mjs', import.meta.url).href;
const indexUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
const { KNOWLEDGE_COMMAND_EVENT, KNOWLEDGE_STATE_EVENT, handleKnowledgeCommand } = (await import(
  commandsUrl
)) as {
  KNOWLEDGE_COMMAND_EVENT: string;
  KNOWLEDGE_STATE_EVENT: string;
  handleKnowledgeCommand: (
    ctx: FakeCtx,
    service: Record<string, unknown>,
    payload: Record<string, unknown>,
    dependencies?: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
};
const { default: applyKnowledge } = (await import(indexUrl)) as {
  default: (ctx: unknown, resources: unknown) => () => void;
};

type Listener = (payload: Record<string, unknown>) => unknown;

interface FakeCtx {
  on(event: string, listener: Listener): () => void;
  emit(event: string, payload: Record<string, unknown>): void;
}

interface Harness {
  ctx: FakeCtx;
  states: { event: string; payload: Record<string, unknown> }[];
  calls: { op: string; args: unknown[] }[];
  service: Record<string, unknown>;
  listeners(): Listener[];
}

const KB = 'C:/临时/知识';
const NOTE = 'C:/临时/知识/笔记.md';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function makeHarness(allowedDirectory: string | null = KB): Harness {
  const listeners = new Map<string, Set<Listener>>();
  const states: { event: string; payload: Record<string, unknown> }[] = [];
  const calls: { op: string; args: unknown[] }[] = [];
  const values: Record<string, unknown> = {};
  if (allowedDirectory !== null) values['knowledge.directory'] = allowedDirectory;
  const ctx: FakeCtx = {
    on(event, listener) {
      const set = listeners.get(event) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(event, set);
      return () => {
        set.delete(listener);
      };
    },
    emit(event, payload) {
      states.push({ event, payload });
    },
  };
  const service: Record<string, unknown> = {};
  for (const op of ['search', 'passages', 'recommend', 'graph', 'images', 'mcp']) {
    service[op] = vi.fn((...args: unknown[]) => {
      calls.push({ op, args });
      return Promise.resolve({ op, args });
    });
  }
  return {
    ctx,
    states,
    calls,
    service,
    listeners: () => [...(listeners.get(KNOWLEDGE_COMMAND_EVENT) ?? [])],
  };
}

function depsFor(_h: Harness, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    platform: 'win32',
    getSettings: () => Promise.resolve({ values: { 'knowledge.directory': KB } }),
    analyze: () => ({ width: 1, height: 1 }),
    ...extra,
  };
}

function lastState(h: Harness): Record<string, unknown> {
  const last = h.states.at(-1);
  expect(last?.event).toBe(KNOWLEDGE_STATE_EVENT);
  return isRecord(last?.payload) ? last.payload : {};
}

describe('资料库插件命令事件', () => {
  it('命令通道名和状态通道名固定', () => {
    expect(KNOWLEDGE_COMMAND_EVENT).toBe('knowledge/command');
    expect(KNOWLEDGE_STATE_EVENT).toBe('knowledge/state');
  });

  it('graph 转发到服务并回原样结果', async () => {
    const h = makeHarness();
    const state = await handleKnowledgeCommand(
      h.ctx,
      h.service,
      { op: 'graph', directory: KB },
      depsFor(h),
    );
    expect(h.calls[0]?.op).toBe('graph');
    expect(h.calls[0]?.args).toEqual([KB]);
    expect(state['ok']).toBe(true);
    expect(isRecord(state['result']) && state['result']['op']).toBe('graph');
  });

  it('images 参数缺省时补空串并注入分析器', async () => {
    const h = makeHarness();
    const analyze = () => ({ width: 1, height: 1 });
    const state = await handleKnowledgeCommand(
      h.ctx,
      h.service,
      { op: 'images', directory: KB },
      depsFor(h, { analyze }),
    );
    expect(state['ok']).toBe(true);
    expect(h.calls[0]?.args).toEqual([KB, '', '', '', { analyze }]);
  });

  it('recommend 校验数量类型并转发路径与目录', async () => {
    const h = makeHarness();
    const state = await handleKnowledgeCommand(
      h.ctx,
      h.service,
      { op: 'recommend', directory: KB, path: NOTE, limit: 3 },
      depsFor(h),
    );
    expect(state['ok']).toBe(true);
    expect(h.calls[0]?.args).toEqual([NOTE, { directory: KB, limit: 3 }]);
  });

  it('passages 缺省数量给 5', async () => {
    const h = makeHarness();
    const state = await handleKnowledgeCommand(
      h.ctx,
      h.service,
      { op: 'passages', directory: KB, question: '按钮对齐' },
      depsFor(h),
    );
    expect(state['ok']).toBe(true);
    expect(h.calls[0]?.args).toEqual([KB, '按钮对齐', 5]);
  });

  it('passages 数量越界时夹到 1 到 20', async () => {
    for (const [limit, expected] of [
      [0, 1],
      [-3, 1],
      [50, 20],
    ]) {
      const h = makeHarness();
      const state = await handleKnowledgeCommand(
        h.ctx,
        h.service,
        { op: 'passages', directory: KB, question: '按钮', limit },
        depsFor(h),
      );
      expect(state['ok']).toBe(true);
      expect(h.calls[0]?.args).toEqual([KB, '按钮', expected]);
    }
  });

  it('mcp 把子命令整条转给服务', async () => {
    const h = makeHarness();
    const command = { op: 'search', question: '按钮' };
    const state = await handleKnowledgeCommand(
      h.ctx,
      h.service,
      { op: 'mcp', command },
      depsFor(h),
    );
    expect(state['ok']).toBe(true);
    expect(h.calls[0]?.args).toEqual([command]);
  });

  it('目录不是绝对路径时回旧文案', async () => {
    const h = makeHarness();
    const state = await handleKnowledgeCommand(
      h.ctx,
      h.service,
      { op: 'graph', directory: '相对路径' },
      depsFor(h),
    );
    expect(state['ok']).toBe(false);
    expect(state['error']).toBe('资料文件夹必须是这台电脑上的完整文件夹位置');
    expect(lastState(h)['error']).toBe(state['error']);
  });

  it('目录和设置不一致时回旧文案', async () => {
    const h = makeHarness();
    const state = await handleKnowledgeCommand(
      h.ctx,
      h.service,
      { op: 'graph', directory: KB },
      depsFor(h, {
        getSettings: () => Promise.resolve({ values: { 'knowledge.directory': 'C:/别的' } }),
      }),
    );
    expect(state['ok']).toBe(false);
    expect(state['error']).toBe('资料文件夹和设置里选的文件夹不一致');
  });

  it('推荐缺笔记路径时回旧文案', async () => {
    const h = makeHarness();
    const state = await handleKnowledgeCommand(
      h.ctx,
      h.service,
      { op: 'recommend', directory: KB },
      depsFor(h),
    );
    expect(state['ok']).toBe(false);
    expect(state['error']).toBe('生成推荐需要提供资料文件夹和笔记在这台电脑上的完整位置');
  });

  it('推荐数量不是数字时回旧文案', async () => {
    const h = makeHarness();
    const state = await handleKnowledgeCommand(
      h.ctx,
      h.service,
      { op: 'recommend', directory: KB, path: NOTE, limit: '3' },
      depsFor(h),
    );
    expect(state['ok']).toBe(false);
    expect(state['error']).toBe('推荐数量必须是数字');
  });

  it('段落检索缺问题时回旧文案', async () => {
    const h = makeHarness();
    const state = await handleKnowledgeCommand(
      h.ctx,
      h.service,
      { op: 'passages', directory: KB },
      depsFor(h),
    );
    expect(state['ok']).toBe(false);
    expect(state['error']).toBe('段落检索命令必须给资料文件夹和问题');
  });

  it('段落数量不是数字时回旧文案', async () => {
    const h = makeHarness();
    const state = await handleKnowledgeCommand(
      h.ctx,
      h.service,
      { op: 'passages', directory: KB, question: '按钮', limit: '5' },
      depsFor(h),
    );
    expect(state['ok']).toBe(false);
    expect(state['error']).toBe('段落数量必须是数字');
  });

  it('不认识的 op 回旧文案', async () => {
    const h = makeHarness();
    const state = await handleKnowledgeCommand(h.ctx, h.service, { op: 'unknown' }, depsFor(h));
    expect(state['ok']).toBe(false);
    expect(state['error']).toBe('知识命令格式不对');
  });

  it('插件入口注册命令监听器并在卸载时解绑', () => {
    const listeners = new Map<string, Set<Listener>>();
    const ctx = {
      fs: () => ({
        list: () => Promise.resolve([]),
        readText: () => Promise.resolve(''),
        size: () => Promise.resolve(0),
        modifiedAt: () => Promise.resolve(0),
        mkdir: () => Promise.resolve(undefined),
        rename: () => Promise.resolve(undefined),
        realpath: (p: string) => p,
      }),
      on(event: string, listener: Listener) {
        const set = listeners.get(event) ?? new Set<Listener>();
        set.add(listener);
        listeners.set(event, set);
        return () => {
          set.delete(listener);
        };
      },
      emit: () => undefined,
      'settings:service': {
        all: () => Promise.resolve({ values: { 'knowledge.directory': KB } }),
      },
    };
    const resources = {
      provide: () => ({ dispose: () => undefined }),
    };
    const dispose = applyKnowledge(ctx, resources);
    expect(listeners.get(KNOWLEDGE_COMMAND_EVENT)?.size).toBe(1);
    dispose();
    expect(listeners.get(KNOWLEDGE_COMMAND_EVENT)?.size).toBe(0);
  });
});

/* eslint-disable @typescript-eslint/no-unsafe-call -- .mjs 导出在 type-aware lint 下类型不可解析 */
import { describe, expect, it } from 'vitest';
import { heavyModeOf } from '../../plugins/dispatch/heavy.mjs';
import { createCenterDispatcher, pick } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const FENG = 'D:/工作库/Ai项目/开源项目/Feng';
const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;

function task(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1',
    title: '改个东西',
    goal: '',
    repoPath: FENG,
    writeScope: ['a.ts'],
    readOnly: false,
    steps: [],
    verify: '',
    notes: '',
    status: 'open',
    ...overrides,
  };
}

describe('heavyModeOf', () => {
  it('只在步骤里写了测试命令也算重活', () => {
    expect(heavyModeOf(task({ steps: ['npx playwright test tests/e2e/a.spec.ts'] }))).toBe('独占');
  });

  it('先去掉禁令再认：只写「不跑全量端到端」的不算重活', () => {
    expect(heavyModeOf(task({ notes: '单测只跑改动碰到的文件，不跑全量端到端' }))).toBeNull();
  });

  it('记忆仓库的件不算', () => {
    expect(heavyModeOf(task({ repoPath: 'D:/记忆/ai-memory', title: '跑端到端' }))).toBeNull();
  });

  it('只读或验收算副本', () => {
    expect(heavyModeOf(task({ title: '跑端到端', readOnly: true }))).toBe('副本');
    expect(heavyModeOf(task({ title: '端到端验收' }))).toBe('副本');
  });

  it('出测试版算独占；显式 heavy 优先', () => {
    expect(heavyModeOf(task({ title: '出测试版' }))).toBe('独占');
    expect(heavyModeOf(task({ title: '跑端到端', heavy: false }))).toBeNull();
    expect(heavyModeOf(task({ title: '随便', heavy: '副本' }))).toBe('副本');
  });
});

describe('pick 重活互斥', () => {
  it('独占件在跑时一件都不起', () => {
    expect(pick(task(), ['独占'])).toEqual({ reason: '独占件在跑', stop: true });
    expect(pick(task({ title: '跑端到端' }), ['独占'])).toEqual({
      reason: '独占件在跑',
      stop: true,
    });
  });

  it('轮到独占件而还有会话在跑：跳过、不插队、原因记等在跑的交回再跑', () => {
    expect(pick(task({ title: '跑端到端' }), [null])).toEqual({
      reason: '等在跑的交回再跑',
      stop: true,
    });
  });

  it('两件重活同一时间只跑一件，轻活照常', () => {
    expect(pick(task({ title: '端到端验收', readOnly: true }), ['副本'])).toEqual({
      reason: '重活一次一件',
      stop: false,
    });
    expect(pick(task(), ['副本'])).toEqual({ reason: '', stop: false });
  });
});

describe('派活重活互斥（端到端行为）', () => {
  function setup() {
    const center = createCenterService({ now: () => 1_000 });
    const started: { config: Record<string, unknown> }[] = [];
    const skipped: { taskId: string; reason: string; at: number }[] = [];
    const dispatcher = createCenterDispatcher({
      center: () => center,
      plan: (request: { memberId?: string }) => ({ memberId: request.memberId ?? 'feng' }),
      freeSlots: () => 3,
      newSessionId: (memberId: string, taskId: string) => `${taskId}-${memberId}-${started.length}`,
      prepareWorkspace: (t: { id: string }) => Promise.resolve({ cwd: `D:/副本/${t.id}` }),
      start: (config: Record<string, unknown>) => started.push({ config }),
      close: () => undefined,
      prompt: () => undefined,
      collectChanges: () => Promise.resolve({ changedFiles: [] }),
      headOf: () => Promise.resolve('h'),
      snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
      limitOf: () => 3,
      paused: () => false,
      now: () => 1_000,
      recordSkipped: (entry: { taskId: string; reason: string; at: number }) => skipped.push(entry),
    });
    return { center, dispatcher, started, skipped };
  }

  function publish(
    env: ReturnType<typeof setup>,
    title: string,
    steps: string[],
    writeScope: string[],
    extra: Record<string, unknown> = {},
  ) {
    const result = env.center.publish(scheduler, {
      title,
      goal: '能用',
      repoPath: FENG,
      writeScope,
      steps,
      verify: '看结果',
      ...extra,
    });
    expect(result.error).toBe('');
    return result.task!.id;
  }

  it('两件重活只起一件，另一件记跳过走 recordSkipped', async () => {
    const env = setup();
    publish(env, '端到端验收甲', ['npx playwright test'], ['src/a.ts'], { readOnly: true });
    publish(env, '端到端验收乙', ['npx playwright test'], ['src/b.ts'], { readOnly: true });
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    expect(env.skipped).toMatchObject([{ reason: '重活一次一件' }]);
  });

  it('独占件等在跑的都交回再起，期间不插队起后面的件', async () => {
    const env = setup();
    publish(env, '普通件', ['改 src/a.ts'], ['src/a.ts']);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    publish(env, '跑整套端到端', ['npx playwright test tests/e2e'], ['src/b.ts']);
    publish(env, '后面那件轻活', ['改 src/c.ts'], ['src/c.ts']);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    expect(env.skipped).toMatchObject([{ reason: '等在跑的交回再跑' }]);
  });

  it('独占件在跑时不起任何新会话', async () => {
    const env = setup();
    publish(env, '跑整套端到端', ['npx playwright test tests/e2e'], ['src/a.ts']);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    publish(env, '普通件', ['改 src/b.ts'], ['src/b.ts']);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    expect(env.skipped).toMatchObject([{ reason: '独占件在跑' }]);
  });
});

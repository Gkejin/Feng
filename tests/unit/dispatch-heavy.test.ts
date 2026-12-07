import { describe, expect, it } from 'vitest';
import { heavyModeOf } from '../../plugins/dispatch/heavy.mjs';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const FENG = 'D:/repo/开源项目/Feng';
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

  it('验收要求里写了跑端到端也算重活', () => {
    expect(heavyModeOf(task({ verify: 'npx playwright test tests/e2e' }))).toBe('独占');
  });

  it('步骤整段写成字符串也认', () => {
    expect(heavyModeOf(task({ steps: '先改代码，再跑 npx playwright test' }))).toBe('独占');
  });

  it('显式 heavy 最优先：别的仓库的也照写，配只读算副本', () => {
    expect(heavyModeOf(task({ repoPath: 'D:/记忆/ai-memory', heavy: '独占' }))).toBe('独占');
    expect(heavyModeOf(task({ title: '随便', readOnly: true, heavy: true }))).toBe('副本');
  });

  it('出测试版算独占；显式 heavy 优先', () => {
    expect(heavyModeOf(task({ title: '出测试版' }))).toBe('独占');
    expect(heavyModeOf(task({ title: '跑端到端', heavy: false }))).toBeNull();
    expect(heavyModeOf(task({ title: '随便', heavy: '副本' }))).toBe('副本');
  });

  it('只在补充里引用 .spec.ts 文件名或行号、没有要跑的命令不算重活', () => {
    expect(
      heavyModeOf(
        task({
          notes: '出处见 tests/e2e/登录.spec.ts:42 行',
          steps: ['参考 foo.spec.ts 第 12 行'],
        }),
      ),
    ).toBeNull();
    expect(heavyModeOf(task({ notes: '见 tests/e2e/a.spec.ts', title: '改个东西' }))).toBeNull();
  });

  it('卡上 heavy:false 优先：碰提交钩子文件也按普通件', () => {
    expect(
      heavyModeOf(
        task({ heavy: false, title: '跑端到端', writeScope: ['config/lint-staged.config.mjs'] }),
      ),
    ).toBeNull();
  });

  it('只改 tests/e2e/ 的改写件判副本写', () => {
    expect(
      heavyModeOf(
        task({
          writeScope: ['tests/e2e/a.spec.ts', 'tests/e2e/b.spec.ts'],
          steps: ['改端到端用例'],
        }),
      ),
    ).toBe('副本写');
  });
});

describe('派活重活互斥（端到端行为）', () => {
  function setup(nowFn = () => 1_000) {
    const center = createCenterService({ now: nowFn });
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
      now: nowFn,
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

  it('两件重活只起一件，另一件记跳过走 recordSkipped，轻活照常起', async () => {
    const env = setup();
    publish(env, '端到端验收甲', ['npx playwright test'], ['src/a.ts'], { readOnly: true });
    publish(env, '端到端验收乙', ['npx playwright test'], ['src/b.ts'], { readOnly: true });
    publish(env, '普通件', ['改 src/c.ts'], ['src/c.ts']);
    await env.dispatcher.tick();
    // 甲起、乙跳过不挡后面的轻活：跳过原因只有重活那条，没有白记的。
    expect(env.started).toHaveLength(2);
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

  it('写范围含 config/lint-staged.config.mjs 的件按独占派：有件在跑时不起、在跑归零后起、它在跑时不派新件', async () => {
    const env = setup();
    publish(env, '普通件', ['改 src/a.ts'], ['src/a.ts']);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    const hookId = publish(
      env,
      '改提交钩子配置',
      ['改 config/lint-staged.config.mjs'],
      ['config/lint-staged.config.mjs'],
    );
    await env.dispatcher.tick();
    // 有件在跑：钩子件不起，记「等在跑的交回再跑」，也不插队起后面的件
    expect(env.started).toHaveLength(1);
    expect(env.skipped).toMatchObject([{ reason: '等在跑的交回再跑' }]);
    // 在跑归零：那件在跑的取消掉（不然清会话后会被当孤儿放回队里重派，又占着位），钩子件起来
    env.center.cancel(scheduler, { taskId: 't1', reason: '测归零' });
    env.dispatcher.sessions.clear();
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(2);
    expect(String(env.started[1]!.config['sessionId'])).toContain(hookId);
    // 它在跑时不派新件
    publish(env, '后面的普通件', ['改 src/b.ts'], ['src/b.ts']);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(2);
    expect(env.skipped.at(-1)).toMatchObject({ reason: '独占件在跑' });
  });

  it('写范围只有 plugins/task-board/package.json 的件照常并行', async () => {
    const env = setup();
    publish(
      env,
      '改插件清单',
      ['改 plugins/task-board/package.json'],
      ['plugins/task-board/package.json'],
    );
    publish(env, '普通件', ['改 src/a.ts'], ['src/a.ts']);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(2);
    expect(env.skipped).toHaveLength(0);
  });

  it('独占件等不到 30 分钟照旧：轻活照常起、独占件仍排在后面等', async () => {
    const T0 = 1_000_000_000;
    let now = T0;
    const env = setup(() => now);
    publish(env, '普通件甲', ['改 src/a.ts'], ['src/a.ts']);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    publish(env, '普通件乙', ['改 src/b.ts'], ['src/b.ts']);
    now = T0 - 10 * 60_000; // 独占件 10 分钟前进队，不到 30 分钟
    publish(env, '跑整套端到端', ['npx playwright test tests/e2e'], ['src/c.ts']);
    now = T0;
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(2);
    expect(env.skipped).toMatchObject([{ reason: '等在跑的交回再跑' }]);
    expect(env.skipped.some((s) => s.reason.includes('等独占件'))).toBe(false);
  });

  it('独占件排队超过 30 分钟：轻活进跳过表、在跑归零就起独占件', async () => {
    const T0 = 1_000_000_000;
    let now = T0;
    const env = setup(() => now);
    publish(env, '普通件甲', ['改 src/a.ts'], ['src/a.ts']);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    publish(env, '普通件乙', ['改 src/b.ts'], ['src/b.ts']);
    now = T0 - 31 * 60_000; // 独占件 31 分钟前进队，超过 30 分钟
    const heavyId = publish(env, '跑整套端到端', ['npx playwright test tests/e2e'], ['src/c.ts']);
    now = T0;
    await env.dispatcher.tick();
    // 新轻活一件不起，跳过原因写明在等谁、等了多久
    expect(env.started).toHaveLength(1);
    expect(env.skipped.some((s) => s.reason === `等独占件：${heavyId} 已等 31 分钟`)).toBe(true);
    // 在跑的会话归零：独占件起来
    env.dispatcher.sessions.clear();
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(2);
    expect(String(env.started[1]!.config['sessionId'])).toContain(heavyId);
  });

  it('点名主助手这类自己领的件：自动派不认领、不起会话', async () => {
    const env = setup();
    const id = publish(env, '主助手自己来做', ['改 src/a.ts'], ['src/a.ts'], {
      pinnedMember: '主助手',
    });
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(0);
    expect(env.skipped.some((s) => s.taskId === id && s.reason.includes('自己领的件'))).toBe(true);
  });

  it('点名 feng 的件留给派满风：自动派不认领、不起会话', async () => {
    const env = setup();
    const id = publish(env, '派满风自己来做', ['改 src/a.ts'], ['src/a.ts'], {
      pinnedMember: 'feng',
    });
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(0);
    expect(env.skipped.some((s) => s.taskId === id && s.reason.includes('派满风'))).toBe(true);
  });

  it('heavy:false 的件碰提交钩子文件也独占不了：有轻活在跑照样起', async () => {
    const env = setup();
    publish(env, '普通件', ['改 src/a.ts'], ['src/a.ts']);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    const id = publish(
      env,
      '跑端到端',
      ['npx playwright test'],
      ['config/lint-staged.config.mjs'],
      { heavy: false },
    );
    await env.dispatcher.tick();
    expect(env.started.some((item) => String(item.config['sessionId']).includes(id))).toBe(true);
    expect(env.skipped).toHaveLength(0);
  });

  it('只改 tests/e2e/ 的副本写件：有轻活在跑照样能起（不独占）', async () => {
    const env = setup();
    publish(env, '普通件', ['改 src/a.ts'], ['src/a.ts']);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    const id = publish(env, '改端到端用例', ['改 a.spec.ts'], ['tests/e2e/a.spec.ts']);
    await env.dispatcher.tick();
    expect(env.started.some((item) => String(item.config['sessionId']).includes(id))).toBe(true);
    expect(env.skipped).toHaveLength(0);
  });

  it('两件副本写不同时起：第二件记「重活一次一件」', async () => {
    const env = setup();
    const first = publish(env, '改端到端用例甲', ['改 a.spec.ts'], ['tests/e2e/a.spec.ts']);
    const second = publish(env, '改端到端用例乙', ['改 b.spec.ts'], ['tests/e2e/b.spec.ts']);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    expect(String(env.started[0]!.config['sessionId'])).toContain(first);
    expect(env.skipped.some((s) => s.taskId === second && s.reason === '重活一次一件')).toBe(true);
  });

  it('重活依赖没过时不挡别的件：轻活照派、不记「等独占件」', async () => {
    const T0 = 1_000_000_000;
    let now = T0;
    const env = setup(() => now);
    const prereqId = publish(env, '前置件', ['改 src/dep.ts'], ['src/dep.ts']);
    now = T0 - 31 * 60_000;
    publish(env, '跑整套端到端', ['npx playwright test tests/e2e'], ['src/c.ts'], {
      dependsOn: [prereqId],
    });
    now = T0;
    const lightId = publish(env, '普通轻活', ['改 src/b.ts'], ['src/b.ts']);
    await env.dispatcher.tick();
    const sessionIds = env.started.map((item) => String(item.config['sessionId']));
    expect(sessionIds.some((id) => id.includes(lightId))).toBe(true);
    expect(env.skipped.some((s) => s.reason.includes('等独占件'))).toBe(false);
  });
});

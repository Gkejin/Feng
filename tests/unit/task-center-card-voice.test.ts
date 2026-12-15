import { describe, expect, it } from 'vitest';
import { createCenter, edit, publish, type Center } from '../../plugins/task-board/center.mjs';
import { checkToneCard } from '../../plugins/dispatch/tone-check.mjs';

const rulesCardUrl = new URL('../../plugins/dispatch/server/rules-card.mjs', import.meta.url).href;
const rulesCardMod = (await import(rulesCardUrl)) as unknown as {
  cardWithRules: (
    memberId: string,
    card: string,
    task?: {
      cwd?: string;
      exists?: (path: string) => Promise<boolean>;
      writeScope?: string[];
      readOnly?: boolean;
      center?: boolean;
      taskType?: string;
      title?: string;
      goal?: string;
    },
  ) => Promise<string>;
};
const { cardWithRules } = rulesCardMod;

const LOCAL_TEST_ERROR_HEAD =
  '本机测试更新禁止写全量检查或重装依赖，请先看项目 AGENTS.md 与测试规范『什么时候测、什么时候打包』，改用轻量增量检查与 npx pnpm 出测试版';
const LOCAL_TEST_GUIDANCE =
  '本机测试更新先看仓库根 AGENTS.md 测试版条款：只检改动部分与受影响单测、只用轻量增量 npx pnpm 出测试版出差量包，禁止跑全量单测、全量端到端或重压完整包。';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const NOW = 1_000_000;

function leaf(extra: Record<string, unknown> = {}) {
  return {
    title: '改登录页',
    goal: '登录按钮点了有反应',
    repoPath: 'D:/仓库',
    writeScope: ['src/login'],
    steps: ['改 src/login/Button.tsx 的点击处理', '跑单测'],
    verify: 'npx vitest run src/login',
    ...extra,
  };
}

function published(center: Center, extra: Record<string, unknown> = {}): string {
  const result = publish(center, scheduler, leaf(extra), NOW);
  expect(result.error).toBe('');
  return result.task!.id;
}

describe('任务卡口吻校验：发布与改卡', () => {
  it('发布时标题、目标、步骤、补充、验收出现人称就退回，写明字段和字', () => {
    const center = createCenter();
    const cases = [
      ['title', '标题', '你的登录页'],
      ['goal', '目标', '让你能登录'],
      ['steps', '步骤', ['你改 Button.tsx', '跑单测']],
      ['notes', '补充', '我测过了'],
      ['verify', '验收', '他验收一下'],
    ] as const;
    for (const [field, label, value] of cases) {
      const result = publish(center, scheduler, leaf({ [field]: value }), NOW);
      expect(result.ok).toBe(false);
      expect(result.error).toContain('人称和来历');
      expect(result.error).toContain(label);
    }
    expect(center.tasks.size).toBe(0);
  });

  it('用户本人发的卡（界面、随手记）不查人称：「我」「你」「他」照收；同样的字主会话发照样退回', () => {
    const center = createCenter();
    const user = { role: 'user' } as const;
    const mine = publish(
      center,
      user,
      { title: '我觉得登录页太慢', goal: '你看看他那边接口是不是卡住；用户说按钮太小' },
      NOW,
    );
    expect(mine.error).toBe('');
    expect(mine.ok).toBe(true);
    const ai = publish(center, scheduler, leaf({ title: '我觉得登录页太慢' }), NOW);
    expect(ai.ok).toBe(false);
    expect(ai.error).toContain('人称和来历');
    expect(center.tasks.size).toBe(1);
  });

  it('来历「用户原话」退回并点出字段和字', () => {
    const center = createCenter();
    const result = publish(center, scheduler, leaf({ goal: '按用户原话改文案' }), NOW);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('目标');
    expect(result.error).toContain('用户');
    expect(result.error).toContain('原话');
    expect(center.tasks.size).toBe(0);
  });

  it('反引号里的代码、路径里的字不算', () => {
    const center = createCenter();
    expect(
      publish(center, scheduler, leaf({ goal: '照 `用户` 对象改名，复用他人写的工具' }), NOW).ok,
    ).toBe(true);
    expect(
      publish(center, scheduler, leaf({ goal: '改 docs/用户指南.md 和 src/他人.ts' }), NOW).ok,
    ).toBe(true);
  });

  it('「其他」「他人」里的他不算', () => {
    const center = createCenter();
    expect(publish(center, scheduler, leaf({ goal: '不影响其他成员的改动' }), NOW).ok).toBe(true);
    expect(publish(center, scheduler, leaf({ goal: '不动他人的文件' }), NOW).ok).toBe(true);
  });

  it('「用户点开浮层」这类把用户当产品里的人来写的句子放行', () => {
    const center = createCenter();
    expect(publish(center, scheduler, leaf({ goal: '用户点开浮层后看到额度' }), NOW).ok).toBe(true);
  });

  it('「自我迭代」放行', () => {
    const center = createCenter();
    expect(publish(center, scheduler, leaf({ goal: '自我迭代前先把用例补齐' }), NOW).ok).toBe(true);
  });

  it('「原话出处.md」这类文件名放行', () => {
    const center = createCenter();
    expect(publish(center, scheduler, leaf({ goal: '原话出处.md 第 3 行改成新的' }), NOW).ok).toBe(
      true,
    );
  });

  it('引述用户的来历句式拦下：「用户 2026-12-06 说要改」', () => {
    const center = createCenter();
    const result = publish(center, scheduler, leaf({ goal: '用户 2026-12-06 说要改' }), NOW);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('目标');
    expect(result.error).toContain('用户');
  });

  it('人称代词拦下：「你去改」', () => {
    const center = createCenter();
    const result = publish(center, scheduler, leaf({ goal: '你去改' }), NOW);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('目标');
    expect(result.error).toContain('你');
  });

  it('人称代词拦下：「他交代的」', () => {
    const center = createCenter();
    const result = publish(center, scheduler, leaf({ goal: '他交代的' }), NOW);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('目标');
    expect(result.error).toContain('他');
  });

  it('改卡时改的字段出现人称或来历就退回，版本不动', () => {
    const center = createCenter();
    const id = published(center);
    const before = center.tasks.get(id)!.version;
    const result = edit(
      center,
      scheduler,
      { taskId: id, note: '改目标', changes: { goal: '你要登录' } },
      NOW,
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain('目标');
    expect(result.error).toContain('你');
    expect(center.tasks.get(id)!.version).toBe(before);
    expect(
      edit(
        center,
        scheduler,
        { taskId: id, note: '改目标', changes: { goal: '按用户原话改' } },
        NOW,
      ).ok,
    ).toBe(false);
  });
});

describe('本机测试更新轻量增量拦截与规范指路', () => {
  it('发测试版卡写跑全量单测或重装依赖被当场拦下且报错带 AGENTS.md 指路', () => {
    const center = createCenter();
    const cases: readonly Record<string, unknown>[] = [
      { title: '出测试版并换版', steps: ['跑全量单测', 'npx pnpm 出测试版'] },
      { taskType: '打包', title: '打本机增量包', steps: ['跑全量端到端确认无回归'] },
      { taskType: '关口', title: '收敛本机检查', verify: '做一遍全仓检查' },
      { taskType: '测试', title: '核对新功能', steps: ['从零重装依赖后再测'] },
      { taskType: '验收', title: '本机验收', steps: ['另建副本重装并验证'] },
      {
        title: '本机测试更新',
        verify: 'npx vitest run --config config/vitest.config.ts --coverage=false',
      },
      {
        title: '换版前核对',
        verify: 'npx playwright test --config config/playwright.config.ts',
      },
      {
        title: '出测试版验证',
        steps: ['不改界面代码，跑全量单测'],
      },
      {
        title: '出测试版验证',
        steps: ['不能跳过全量单测'],
      },
    ];
    for (const extra of cases) {
      const result = publish(center, scheduler, leaf(extra), NOW);
      expect(result.ok).toBe(false);
      expect(result.error).toContain(LOCAL_TEST_ERROR_HEAD);
      expect(result.error).toContain('AGENTS.md');
    }
    expect(center.tasks.size).toBe(0);
  });

  it('改卡往测试版卡写入全量单测或将普通卡改成打包类含全量单测时拦下且版本不动', () => {
    const center = createCenter();
    const testBuildId = published(center, {
      taskType: '打包',
      title: '出测试版给本机体验',
      steps: ['npx pnpm 出测试版'],
      verify:
        'npx vitest run --config config/vitest.config.ts tests/unit/task-center-card-voice.test.ts',
    });
    const before = center.tasks.get(testBuildId)!.version;
    const edited = edit(
      center,
      scheduler,
      { taskId: testBuildId, note: '加全量验收', changes: { verify: '跑全量单测' } },
      NOW,
    );
    expect(edited.ok).toBe(false);
    expect(edited.error).toContain(LOCAL_TEST_ERROR_HEAD);
    expect(center.tasks.get(testBuildId)!.version).toBe(before);

    const normalId = published(center, {
      title: '改工具函数',
      steps: ['跑全量单测'],
    });
    const turnedPack = edit(
      center,
      scheduler,
      { taskId: normalId, note: '改类型为打包', changes: { taskType: '打包' } },
      NOW,
    );
    expect(turnedPack.ok).toBe(false);
    expect(turnedPack.error).toContain(LOCAL_TEST_ERROR_HEAD);
    expect(center.tasks.get(normalId)!.taskType).toBe('未分类');
  });

  it('写不跑全量单测、禁止全量端到端与带目标文件的增量命令不被误拦', () => {
    const center = createCenter();
    const allowed: readonly Record<string, unknown>[] = [
      {
        taskType: '打包',
        title: '出测试版并换版',
        steps: ['只跑受影响单测，不跑全量单测', '禁止全量端到端', 'npx pnpm 出测试版'],
        verify:
          'npx vitest run --config config/vitest.config.ts tests/unit/task-center-card-voice.test.ts --coverage=false',
      },
      {
        taskType: '验收',
        title: '本机测试验收',
        notes:
          '禁止跑全量单测、全量端到端，不要从零重装依赖或另建副本重装，严禁跑不带目标文件的 vitest run',
        verify: 'npx playwright test --config config/playwright.config.ts visual.spec.ts',
      },
    ];
    for (const extra of allowed) {
      const result = publish(center, scheduler, leaf(extra), NOW);
      expect(result.error).toBe('');
      expect(result.ok).toBe(true);
    }
  });

  it('正式对外发布卡不被误拦，但否定正式版的测试版卡仍被拦下', () => {
    const center = createCenter();
    const formalCases: readonly Record<string, unknown>[] = [
      {
        taskType: '打包',
        title: '出正式版 v0.2.0',
        steps: ['跑全量单测', 'npx pnpm pack:发布'],
        verify: 'npx vitest run --config config/vitest.config.ts',
      },
      {
        taskType: '关口',
        title: '对外发布前关口检查',
        steps: ['执行全仓检查与全量端到端'],
        verify: 'npx playwright test --config config/playwright.config.ts',
      },
      {
        taskType: '打包',
        title: '推送新版本到远端',
        steps: ['跑全量单测后推送'],
      },
    ];
    for (const extra of formalCases) {
      const result = publish(center, scheduler, leaf(extra), NOW);
      expect(result.error).toBe('');
      expect(result.ok).toBe(true);
    }

    const fakeFormal = publish(
      center,
      scheduler,
      leaf({
        taskType: '打包',
        title: '出测试版（不出正式版、不推送）',
        steps: ['跑全量单测'],
      }),
      NOW,
    );
    expect(fakeFormal.ok).toBe(false);
    expect(fakeFormal.error).toContain(LOCAL_TEST_ERROR_HEAD);
  });

  it('直派口吻检查 checkToneCard 同步拦截测试版全量写法并放行禁令与正式发布卡', async () => {
    const blocked = await checkToneCard(
      '【任务卡】出测试版并换版\n步骤：1. 跑全量单测 2. npx pnpm 出测试版',
      { scriptPath: '' },
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.skipped).toBe(false);
    expect(blocked.problems.join('\n')).toContain(LOCAL_TEST_ERROR_HEAD);
    expect(blocked.problems.join('\n')).toContain('AGENTS.md');

    const allowedBan = await checkToneCard(
      '【任务卡】出测试版并换版\n步骤：只跑受影响单测，不跑全量单测，禁止全量端到端，最后 npx pnpm 出测试版',
      { scriptPath: '' },
    );
    expect(allowedBan.ok).toBe(true);

    const allowedFormal = await checkToneCard(
      '【任务卡】出正式版对外发布\n步骤：跑全量单测，再 npx pnpm pack:发布',
      { scriptPath: '' },
    );
    expect(allowedFormal.ok).toBe(true);
  });

  it('rules-card 给打包/关口/测试版/换版卡自动注入增量规范指引，普通开发卡和正式发布卡不注入', async () => {
    const packCard = await cardWithRules('feng', '【任务卡】打包本机体验版本', {
      writeScope: ['scripts/build-release.mjs'],
      taskType: '打包',
    });
    expect(packCard).toContain(LOCAL_TEST_GUIDANCE);

    const gateCard = await cardWithRules('feng', '【任务卡】整理本机更新关口', {
      writeScope: ['scripts/affected-checks.mjs'],
      taskType: '关口',
    });
    expect(gateCard).toContain(LOCAL_TEST_GUIDANCE);

    const testBuildByTask = await cardWithRules('feng', '按步骤执行', {
      writeScope: ['scripts/build-release.mjs'],
      title: '出测试版验证菜单修复',
    });
    expect(testBuildByTask).toContain(LOCAL_TEST_GUIDANCE);

    const swapByCardText = await cardWithRules(
      'feng',
      '任务 t99（第 1 版）：本机换版验证\n要做成：出测试版并换上本机安装目录',
      { writeScope: ['scripts/build-release.mjs'], center: true },
    );
    expect(swapByCardText).toContain(LOCAL_TEST_GUIDANCE);
    expect(swapByCardText.split(LOCAL_TEST_GUIDANCE).length - 1).toBe(1);

    const devCard = await cardWithRules('feng', '【任务卡】修复设置页开关样式', {
      writeScope: ['apps/ui/src/pages/Settings.tsx'],
      taskType: '开发',
      title: '修复设置页开关样式',
      goal: '开关对齐',
    });
    expect(devCard).not.toContain(LOCAL_TEST_GUIDANCE);

    const formalCard = await cardWithRules('feng', '【任务卡】出正式版对外发布', {
      writeScope: ['scripts/build-release.mjs'],
      taskType: '打包',
      title: '出正式版对外发布',
    });
    expect(formalCard).not.toContain(LOCAL_TEST_GUIDANCE);
  });
});

import { describe, expect, it } from 'vitest';
import { createCenter, edit, publish, type Center } from '../../plugins/task-board/center.mjs';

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

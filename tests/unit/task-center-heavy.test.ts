/* eslint-disable @typescript-eslint/no-unsafe-call -- .mjs 导出在 type-aware lint 下类型不可解析 */
import { describe, expect, it } from 'vitest';
import {
  createCenter,
  edit,
  publish,
  taskCard,
  viewCenter,
} from '../../plugins/task-board/center.mjs';
import { heavyModeOf } from '../../plugins/dispatch/heavy.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const FENG = 'D:/工作库/Ai项目/开源项目/Feng';
const NOW = 1_000_000;

function leaf(extra: Record<string, unknown> = {}) {
  return {
    title: '改登录页',
    goal: '登录按钮点了有反应',
    repoPath: FENG,
    writeScope: ['src/login'],
    steps: ['改 src/login/Button.tsx 的点击处理', '跑单测'],
    verify: 'npx vitest run src/login',
    ...extra,
  };
}

describe('任务中心的 heavy 字段', () => {
  it('发布带 heavy: true 存得下，视图和任务卡都带出来', () => {
    const center = createCenter();
    const result = publish(center, scheduler, leaf({ heavy: true }), NOW);
    expect(result.error).toBe('');
    const id = result.task!.id;
    expect(center.tasks.get(id)!.heavy).toBe(true);
    const view = viewCenter(center, NOW);
    expect(view.tasks.find((task) => task.id === id)!.heavy).toBe(true);
    expect(taskCard(center.tasks.get(id)!)).toContain('重活');
    expect(heavyModeOf(center.tasks.get(id)!)).toBe('独占');
  });

  it('发布带 heavy: false 存得下：标题里谈到整套界面测试也不算重活', () => {
    const center = createCenter();
    const result = publish(
      center,
      scheduler,
      leaf({ title: '整理全量端到端和出测试版的玩法文档', heavy: false }),
      NOW,
    );
    expect(result.error).toBe('');
    const task = center.tasks.get(result.task!.id)!;
    expect(task.heavy).toBe(false);
    expect(viewCenter(center, NOW).tasks.find((item) => item.id === task.id)!.heavy).toBe(false);
    expect(taskCard(task)).toContain('不是重活');
    expect(heavyModeOf(task)).toBeNull();
  });

  it('改任务能改 heavy，改完以字段为准', () => {
    const center = createCenter();
    const id = publish(center, scheduler, leaf({ title: '跑全量端到端' }), NOW).task!.id;
    expect(heavyModeOf(center.tasks.get(id)!)).toBe('独占');
    const result = edit(
      center,
      scheduler,
      { taskId: id, changes: { heavy: false }, note: '只是谈到端到端，不真跑' },
      NOW,
    );
    expect(result.error).toBe('');
    expect(center.tasks.get(id)!.heavy).toBe(false);
    expect(center.tasks.get(id)!.version).toBe(2);
    expect(heavyModeOf(center.tasks.get(id)!)).toBeNull();
    const back = edit(
      center,
      scheduler,
      { taskId: id, changes: { heavy: true }, note: '改成真要跑整套界面' },
      NOW,
    );
    expect(back.error).toBe('');
    expect(center.tasks.get(id)!.heavy).toBe(true);
  });

  it('发布和改任务都只收布尔，写成别的当场报错', () => {
    const center = createCenter();
    const bad = publish(center, scheduler, leaf({ heavy: '要跑' }), NOW);
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('重活标记（heavy）只能写 true 或 false');
    expect(center.tasks.size).toBe(0);

    const id = publish(center, scheduler, leaf(), NOW).task!.id;
    const badEdit = edit(
      center,
      scheduler,
      { taskId: id, changes: { heavy: '是的' }, note: '想标成重活' },
      NOW,
    );
    expect(badEdit.ok).toBe(false);
    expect(badEdit.error).toContain('重活标记（heavy）只能写 true 或 false');
    expect(center.tasks.get(id)!.heavy).toBeNull();
    expect(center.tasks.get(id)!.version).toBe(1);
  });

  it('没写 heavy 的照旧按文字认', () => {
    const center = createCenter();
    const id = publish(center, scheduler, leaf({ title: '跑全量端到端' }), NOW).task!.id;
    expect(center.tasks.get(id)!.heavy).toBeNull();
    expect(heavyModeOf(center.tasks.get(id)!)).toBe('独占');
    const quietId = publish(center, scheduler, leaf({ notes: '只跑本次改到的单测' }), NOW).task!.id;
    expect(heavyModeOf(center.tasks.get(quietId)!)).toBeNull();
  });

  it('heavy: true 的只读或验收件按副本判', () => {
    const center = createCenter();
    const readOnly = publish(
      center,
      scheduler,
      leaf({ title: '看一遍端到端怎么跑的', readOnly: true, writeScope: [], heavy: true }),
      NOW,
    );
    expect(readOnly.error).toBe('');
    expect(heavyModeOf(center.tasks.get(readOnly.task!.id)!)).toBe('副本');
  });
});

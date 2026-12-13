import { describe, expect, it } from 'vitest';
import {
  accept,
  claim,
  createCenter,
  edit,
  publish,
  submit,
} from '../../plugins/task-board/center.mjs';

const scheduler = { role: 'scheduler' as const, memberId: 'main-brain' };
const dispatcher = { role: 'dispatcher' as const };
const NOW = 1_700_000_000_000;

/** 「还有下一轮」的分组，下级全通过；按参数把分组在内存里摆成已通过或已作废。 */
function strandedGroup(status: 'accepted' | 'cancelled') {
  const center = createCenter();
  const parent = publish(
    center,
    scheduler,
    { title: '收口分组', container: true, moreRounds: true },
    NOW,
  );
  expect(parent.error).toBe('');
  const parentId = parent.task!.id;
  const child = publish(
    center,
    scheduler,
    {
      parentId,
      title: '下级活',
      goal: '做完',
      repoPath: 'D:/仓库',
      writeScope: ['a'],
      steps: ['改 a'],
      verify: '检查 a',
    },
    NOW,
  );
  expect(child.error).toBe('');
  const childId = child.task!.id;
  expect(
    claim(center, dispatcher, { taskId: childId, memberId: 'feng', sessionId: 's1' }, NOW).ok,
  ).toBe(true);
  expect(submit(center, dispatcher, { taskId: childId, changedFiles: [] }, NOW).error).toBe('');
  expect(accept(center, scheduler, { taskId: childId }, NOW).error).toBe('');
  // 旧路径留下的样子：内存里分组已经结了（通过或作废），moreRounds 还是 true。
  center.tasks.get(parentId)!.status = status;
  return { center, parentId };
}

describe('已结分组 moreRounds 收口的放行校验', () => {
  it('已通过、只改 moreRounds（其他键为 undefined 也算没改）：放行，分组收成通过', () => {
    const { center, parentId } = strandedGroup('accepted');
    const result = edit(
      center,
      scheduler,
      {
        taskId: parentId,
        changes: { moreRounds: false, title: undefined },
        note: '最后一轮做完了',
      },
      NOW,
    );

    expect(result.error).toBe('');
    expect(result.ok).toBe(true);
    expect(center.tasks.get(parentId)?.status).toBe('accepted');
    expect(center.tasks.get(parentId)?.moreRounds).toBe(false);
  });

  it('已通过但顺带改了别的字段：一律拦下，任务原样不动', () => {
    const { center, parentId } = strandedGroup('accepted');
    const result = edit(
      center,
      scheduler,
      {
        taskId: parentId,
        changes: { moreRounds: false, title: '顺手改个标题' },
        note: '收口顺带改名',
      },
      NOW,
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain('不能再改');
    expect(center.tasks.get(parentId)?.title).toBe('收口分组');
    expect(center.tasks.get(parentId)?.moreRounds).toBe(true);
  });

  it('已作废的分组：只改 moreRounds 也拦下，作废不会被收口翻回来', () => {
    const { center, parentId } = strandedGroup('cancelled');
    const result = edit(
      center,
      scheduler,
      { taskId: parentId, changes: { moreRounds: false }, note: '想收口作废的分组' },
      NOW,
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain('不能再改');
    expect(center.tasks.get(parentId)?.status).toBe('cancelled');
    expect(center.tasks.get(parentId)?.moreRounds).toBe(true);
  });
});

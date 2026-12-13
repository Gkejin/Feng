import { describe, expect, it } from 'vitest';
import {
  checkpointCountText,
  checkpointGroupTitle,
  checkpointTag,
  FIRST_OF_TASK_TAG,
  groupCheckpoints,
  moreCheckpointText,
  NO_TASK_GROUP,
} from './checkpoint-groups';
import { mergeUndoPage } from './UndoCenter';

// 恢复点只写分组用得上的几列：编号、任务、时间。
const point = (id: string, taskId: string, createdAt: number) => ({ id, taskId, createdAt });

describe('恢复点按任务分组', () => {
  it('组按组里最新一条排、新的在前；组内新的在前', () => {
    const groups = groupCheckpoints([
      point('a1', 'A', 100),
      point('b1', 'B', 150),
      point('a2', 'A', 300),
      point('b2', 'B', 200),
    ]);
    expect(groups.map((group) => group.taskId)).toEqual(['A', 'B']);
    expect(groups[0]?.items.map((item) => item.id)).toEqual(['a2', 'a1']);
    expect(groups[1]?.items.map((item) => item.id)).toEqual(['b2', 'b1']);
  });

  it('没挂在任务上的归一组，跟别的组一样按最新一条排', () => {
    const groups = groupCheckpoints([
      point('x1', '', 500),
      point('a1', 'A', 400),
      point('x2', '', 100),
    ]);
    expect(groups.map((group) => group.taskId)).toEqual(['', 'A']);
    expect(groups[0]?.items.map((item) => item.id)).toEqual(['x1', 'x2']);
    expect(checkpointGroupTitle('', '随便什么')).toBe(NO_TASK_GROUP);
    expect(NO_TASK_GROUP).toBe('没挂在任务上的恢复点');
  });

  it('翻出更早的一页：老条目并进已有的组，组头不重复', () => {
    const first = [point('a3', 'A', 900), point('b2', 'B', 800), point('a2', 'A', 700)];
    const older = [point('b1', 'B', 300), point('a1', 'A', 200), point('c1', 'C', 100)];
    const shown = mergeUndoPage(first, older, first.length);
    const groups = groupCheckpoints(shown);
    expect(groups.map((group) => group.taskId)).toEqual(['A', 'B', 'C']);
    expect(groups[0]?.items.map((item) => item.id)).toEqual(['a3', 'a2', 'a1']);
    expect(groups[1]?.items.map((item) => item.id)).toEqual(['b2', 'b1']);
    expect(new Set(groups.map((group) => group.taskId)).size).toBe(groups.length);
  });

  it('一条都没有就没有组', () => {
    expect(groupCheckpoints([])).toEqual([]);
  });
});

describe('组头、标签和列表底那行', () => {
  it('组头读得到标题写标题，读不到写「任务 编号」，右边写列出来的条数', () => {
    expect(checkpointGroupTitle('t9', '整理周报')).toBe('整理周报');
    expect(checkpointGroupTitle('t9', '')).toBe('任务 t9');
    expect(checkpointCountText(3)).toBe('3 个恢复点');
  });

  it('firstOfTask 那条标「这件开始前」，别的和没挂任务的不标', () => {
    expect(checkpointTag({ taskId: 'A', firstOfTask: true })).toBe(FIRST_OF_TASK_TAG);
    expect(FIRST_OF_TASK_TAG).toBe('这件开始前');
    expect(checkpointTag({ taskId: 'A', firstOfTask: false })).toBe('');
    expect(checkpointTag({ taskId: 'A' })).toBe('');
    expect(checkpointTag({ taskId: '', firstOfTask: true })).toBe('');
  });

  it('还有更早的写「还有 N 个更早的恢复点」，翻完不出这行', () => {
    expect(moreCheckpointText(250, 200)).toBe('还有 50 个更早的恢复点');
    expect(moreCheckpointText(200, 200)).toBe('');
    expect(moreCheckpointText(0, 0)).toBe('');
  });
});

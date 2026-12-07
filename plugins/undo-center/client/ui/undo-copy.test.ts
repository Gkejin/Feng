import { describe, expect, it } from 'vitest';
import type { WorktreeCheckpointItem, WorktreeUndoItem } from '@feng/contracts';
import { checkpointStateLabel, undoStateLabel } from './undo-copy';

function write(patch: Partial<WorktreeUndoItem>): WorktreeUndoItem {
  return {
    id: 'u1',
    worktreeId: 'w1',
    taskId: 't1',
    memberId: '陈默',
    path: 'D:/repo/src/a.ts',
    relativePath: 'src/a.ts',
    label: '新建 src/a.ts',
    kind: 'create',
    risk: 'danger',
    state: 'available',
    reason: '',
    impact: '',
    beforePreview: '',
    afterPreview: '',
    createdAt: 0,
    deadline: 1,
    undoneAt: null,
    undoable: true,
    ...patch,
  };
}

function checkpoint(patch: Partial<WorktreeCheckpointItem>): WorktreeCheckpointItem {
  return {
    id: 'c1',
    worktreeId: 'w1',
    taskId: 't1',
    memberId: '陈默',
    label: 'bash 前',
    tool: 'bash',
    tree: 'abc',
    state: 'available',
    reason: '',
    createdAt: 0,
    deadline: 1,
    undoneAt: null,
    ...patch,
  };
}

describe('撤回中心写入记录的状态说明', () => {
  it('离开可撤状态的普通写入按状态说清，不笼统写不可撤回', () => {
    expect(undoStateLabel(write({ state: 'merged', undoable: false }), false)).toBe(
      '已并回原项目 · 不能在这里撤回',
    );
    expect(undoStateLabel(write({ state: 'undone', undoable: false }), false)).toBe('已撤回');
    expect(
      undoStateLabel(write({ state: 'stale', undoable: false, reason: '副本已删' }), false),
    ).toBe('副本已删');
    expect(undoStateLabel(write({ state: 'stale', undoable: false }), false)).toBe('已失效');
  });

  it('登记的外部动作一律不可撤回', () => {
    expect(
      undoStateLabel(write({ kind: 'external', state: 'stale', undoable: false }), false),
    ).toBe('不可撤回');
  });

  it('还能撤的看有没有过撤销窗口', () => {
    expect(undoStateLabel(write({}), true)).toBe('已过撤回期限');
    expect(undoStateLabel(write({}), false)).toBe('可撤回 · 需审批');
    expect(undoStateLabel(write({ undoable: false }), false)).toBe('不可撤回');
  });
});

describe('撤回中心检查点的状态说明', () => {
  it('每种状态各有一句', () => {
    expect(checkpointStateLabel(checkpoint({ state: 'undone' }), false)).toBe('已撤回');
    expect(checkpointStateLabel(checkpoint({ state: 'merged' }), false)).toBe(
      '已并回原项目 · 不能在这里撤回',
    );
    expect(
      checkpointStateLabel(checkpoint({ state: 'stale', reason: '文件已被改过' }), false),
    ).toBe('文件已被改过');
    expect(checkpointStateLabel(checkpoint({ state: 'stale' }), false)).toBe('已失效');
    expect(checkpointStateLabel(checkpoint({}), true)).toBe('已过撤回期限');
    expect(checkpointStateLabel(checkpoint({}), false)).toBe('可回到这个点 · 需审批');
  });
});

describe('工作副本已经不在用时说清不能撤', () => {
  it('记录还标着可撤，但工作副本收起了：不写「可撤回」，写为什么撤不了', () => {
    expect(undoStateLabel(write({}), false, false)).toBe('工作副本已不在用 · 不能在这里撤回');
    expect(checkpointStateLabel(checkpoint({}), false, false)).toBe(
      '工作副本已不在用 · 不能在这里撤回',
    );
    // 已经撤过、并回的照原来的说法，不被这一句盖掉。
    expect(undoStateLabel(write({ state: 'undone' }), false, false)).toBe('已撤回');
    expect(checkpointStateLabel(checkpoint({ state: 'merged' }), false, false)).toBe(
      '已并回原项目 · 不能在这里撤回',
    );
  });
});

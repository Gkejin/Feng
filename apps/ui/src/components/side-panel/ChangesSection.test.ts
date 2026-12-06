import { describe, expect, it } from 'vitest';
import type { WorktreeUndoItem } from '@feng/contracts';
import { visibleChanges, worktreesLoaded } from './ChangesSection';

// 撤回清单里也留着已合并、已撤销、已失效和明确不可撤回的条目；右栏只列这次还能撤的改动。
function undo(
  id: string,
  createdAt: number,
  overrides: Partial<WorktreeUndoItem> = {},
): WorktreeUndoItem {
  return {
    id,
    worktreeId: 'w-1',
    taskId: 't-1',
    memberId: 'fake-member',
    path: `C:\\work\\copy\\src\\${id}.ts`,
    relativePath: `src/${id}.ts`,
    label: `写入 ${id}`,
    kind: 'overwrite',
    risk: 'danger',
    state: 'available',
    reason: '',
    impact: '恢复会覆盖当前文件',
    beforePreview: '',
    afterPreview: '',
    createdAt,
    deadline: createdAt + 60_000,
    undoneAt: null,
    ...overrides,
  };
}

describe('右栏更改组：能撤回的改动', () => {
  it('只留 available 且没标不可撤回的，已合并、已撤销、已失效都滤掉', () => {
    const items = [
      undo('keep', 100),
      undo('merged', 200, { state: 'merged' }),
      undo('undone', 300, { state: 'undone' }),
      undo('stale', 400, { state: 'stale' }),
      undo('locked', 500, { undoable: false }),
      undo('explicit', 600, { undoable: true }),
    ];

    expect(visibleChanges(items).map((item) => item.id)).toEqual(['explicit', 'keep']);
  });

  it('新的在前，按 createdAt 倒序排，不改动传进来的数组', () => {
    const items = [undo('middle', 20), undo('oldest', 10), undo('newest', 30)];

    expect(visibleChanges(items).map((item) => item.id)).toEqual(['newest', 'middle', 'oldest']);
    expect(items.map((item) => item.id)).toEqual(['middle', 'oldest', 'newest']);
  });

  it('没有能撤回的改动时是空数组', () => {
    expect(visibleChanges([])).toEqual([]);
    expect(visibleChanges([undo('merged', 1, { state: 'merged' })])).toEqual([]);
  });
});

// 工作副本插件不跟启动一起加载：它没到位时右栏不去读撤回记录，否则基座回 PLUGIN_NOT_LOADED、
// 后台每次启动都记一条命令失败。这里只验「什么时候算到位」，发命令由组件照这个结果决定。
describe('右栏更改组：工作副本插件到位了才读撤回记录', () => {
  it('清单还没到、清单里没有它、插件关着时都不读', () => {
    expect(worktreesLoaded(null)).toBe(false);
    expect(worktreesLoaded(undefined)).toBe(false);
    expect(worktreesLoaded(new Set())).toBe(false);
    expect(worktreesLoaded(new Set(['dispatch', 'chat', 'approvals']))).toBe(false);
  });

  it('工作副本插件加载完了就读一次现状', () => {
    expect(worktreesLoaded(new Set(['worktrees']))).toBe(true);
    expect(worktreesLoaded(new Set(['dispatch', 'worktrees']))).toBe(true);
  });
});

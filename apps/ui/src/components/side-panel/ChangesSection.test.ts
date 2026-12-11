import { describe, expect, it } from 'vitest';
import type { WorktreeUndoItem } from '@feng/contracts';
import { changesGroupShown, visibleChanges, worktreesLoaded } from './ChangesSection';

// 撤回清单里也留着已合并、已撤销、已失效和明确不可撤回的条目；右栏只列这次还能撤的改动。
// 记录默认都是正在看的这段对话（HERE）派活时写下的。
const HERE = 'conv-here';

/** 加对话号之前写下的旧记录：没有 conversationId 这一项。 */
function legacyUndo(id: string, createdAt: number): WorktreeUndoItem {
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
  };
}

function undo(
  id: string,
  createdAt: number,
  overrides: Partial<WorktreeUndoItem> = {},
): WorktreeUndoItem {
  return { ...legacyUndo(id, createdAt), conversationId: HERE, ...overrides };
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

    expect(visibleChanges(items, HERE).map((item) => item.id)).toEqual(['explicit', 'keep']);
  });

  it('新的在前，按 createdAt 倒序排，不改动传进来的数组', () => {
    const items = [undo('middle', 20), undo('oldest', 10), undo('newest', 30)];

    expect(visibleChanges(items, HERE).map((item) => item.id)).toEqual([
      'newest',
      'middle',
      'oldest',
    ]);
    expect(items.map((item) => item.id)).toEqual(['middle', 'oldest', 'newest']);
  });

  it('没有能撤回的改动时是空数组', () => {
    expect(visibleChanges([], HERE)).toEqual([]);
    expect(visibleChanges([undo('merged', 1, { state: 'merged' })], HERE)).toEqual([]);
  });
});

// 右栏标题是「对话概览」：改动文件只列中栏正在看的那段对话里派活改的，切对话就换。
describe('右栏更改组：只列这次对话的改动', () => {
  it('两段对话的改动混在一起，取哪段只得哪段', () => {
    const items = [
      undo('here-old', 10),
      undo('there', 20, { conversationId: 'conv-there' }),
      undo('here-new', 30),
    ];

    expect(visibleChanges(items, HERE).map((item) => item.id)).toEqual(['here-new', 'here-old']);
    expect(visibleChanges(items, 'conv-there').map((item) => item.id)).toEqual(['there']);
  });

  it('没记对话号的旧记录不列，它们只在撤回中心里看', () => {
    const items = [
      legacyUndo('legacy', 10),
      undo('blank', 20, { conversationId: '' }),
      undo('kept', 30),
    ];

    expect(visibleChanges(items, HERE).map((item) => item.id)).toEqual(['kept']);
  });

  it('临时新对话还没有对话号，一条都不列', () => {
    const items = [undo('kept', 30), undo('blank', 20, { conversationId: '' })];

    expect(visibleChanges(items, '')).toEqual([]);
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

describe('改动文件这一组空着时不画', () => {
  it('当前对话一条也没有、也没有要说的话：整组不露；有一行或有一句提示就照旧露出来', () => {
    expect(changesGroupShown(0, '')).toBe(false);
    expect(changesGroupShown(1, '')).toBe(true);
    expect(changesGroupShown(0, '没能打开撤回中心：撤回中心插件关着')).toBe(true);
  });
});

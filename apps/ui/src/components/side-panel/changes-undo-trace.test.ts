import { describe, expect, it } from 'vitest';
import type { WorktreeUndoItem, WorktreeUndoResult } from '@feng/contracts';
import {
  CHANGES_SHOWN,
  changeRows,
  undoWarningOf,
  UNDONE_TRACE_MS,
  visibleChanges,
  withUndoTrace,
} from './ChangesSection';

function item(id: string, createdAt: number, state: WorktreeUndoItem['state'] = 'available') {
  return {
    id,
    label: `${id}.ts`,
    conversationId: 'c1',
    state,
    createdAt,
  } as unknown as WorktreeUndoItem;
}

function result(
  entryId: string,
  kind: WorktreeUndoResult['kind'],
  reason = '',
): WorktreeUndoResult {
  return { resultId: `r-${entryId}-${kind}`, kind, entryId, relativePath: `${entryId}.ts`, reason };
}

describe('右栏「改动文件」的撤回留痕', () => {
  it('撤回成功的那行灰着插回原位，不算进计数', () => {
    const items = [item('a', 3), item('b', 2, 'undone'), item('c', 1)];
    const traces = withUndoTrace(new Map(), result('b', 'done'), 1000);
    const rows = changeRows(items, 'c1', traces, 1000 + 100);
    expect(rows.map((row) => `${row.kind}:${row.item.id}`)).toEqual([
      'change:a',
      'undone:b',
      'change:c',
    ]);
    expect(visibleChanges(items, 'c1')).toHaveLength(2);
  });

  it('灰行留够时间就没了', () => {
    const items = [item('b', 2, 'undone')];
    const traces = withUndoTrace(new Map(), result('b', 'done'), 1000);
    expect(changeRows(items, 'c1', traces, 1000 + UNDONE_TRACE_MS)).toEqual([]);
  });

  it('没撤成、还能撤的那行照常能点，下面写一行原因', () => {
    const items = [item('a', 3)];
    const failed = withUndoTrace(new Map(), result('a', 'failed', '复查时文件又改过了'), 1);
    expect(changeRows(items, 'c1', failed, 2)).toEqual([
      { kind: 'change', item: items[0], warning: '上次撤回没成：复查时文件又改过了' },
    ]);
    const denied = withUndoTrace(new Map(), result('a', 'denied', '审批没通过'), 1);
    expect(changeRows(items, 'c1', denied, 2)[0]).toMatchObject({ warning: '上次撤回没通过审批' });
  });

  it('没撤成又已经不能撤的，行照现规则消失', () => {
    const items = [item('a', 3, 'stale')];
    const traces = withUndoTrace(new Map(), result('a', 'failed', '副本已删'), 1);
    expect(changeRows(items, 'c1', traces, 2)).toEqual([]);
  });

  it('别的对话、临时新对话不出留痕', () => {
    const items = [item('b', 2, 'undone')];
    const traces = withUndoTrace(new Map(), result('b', 'done'), 1);
    expect(changeRows(items, 'c2', traces, 2)).toEqual([]);
    expect(changeRows(items, '', traces, 2)).toEqual([]);
  });

  it('照常的行最多列 CHANGES_SHOWN 条，灰行另算', () => {
    const items = Array.from({ length: CHANGES_SHOWN + 2 }, (_, i) => item(`f${i}`, 100 - i));
    items.push(item('gone', 1000, 'undone'));
    const traces = withUndoTrace(new Map(), result('gone', 'done'), 1);
    const rows = changeRows(items, 'c1', traces, 2);
    expect(rows.filter((row) => row.kind === 'change')).toHaveLength(CHANGES_SHOWN);
    expect(rows[0]).toMatchObject({ kind: 'undone' });
  });

  it('审批中、撤回成功不写警示小字', () => {
    expect(undoWarningOf(undefined)).toBe('');
    expect(undoWarningOf({ kind: 'done', reason: '', at: 1 })).toBe('');
  });
});

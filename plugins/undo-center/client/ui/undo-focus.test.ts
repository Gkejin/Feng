import { describe, expect, it } from 'vitest';
import { EMPTY_FILTERS, NOT_IN_RECENT, undoFocusPlan, type UndoFilters } from './undo-focus';

const items = [
  { id: 'u1', taskId: 't1', memberId: 'feng', createdAt: 1000 },
  { id: 'u2', taskId: 't2', memberId: 'codex', createdAt: 2000 },
];
const all: UndoFilters = EMPTY_FILTERS;

describe('右栏点了一处改动，撤回中心打开后怎么定位', () => {
  it('还没读到列表时先等，不急着说不在', () => {
    expect(undoFocusPlan('u1', [], all, false)).toEqual({ kind: 'wait' });
  });

  it('在当前筛选下看得见：直接定位', () => {
    expect(undoFocusPlan('u1', items, all, true)).toEqual({ kind: 'locate' });
    expect(undoFocusPlan('u2', items, { ...all, member: 'codex' }, true)).toEqual({
      kind: 'locate',
    });
  });

  it('被筛掉了：换成它那个任务、其余筛选清掉，再定位', () => {
    expect(
      undoFocusPlan('u1', items, { task: 't2', member: 'codex', from: '', to: '' }, true),
    ).toEqual({ kind: 'refilter', filters: { task: 't1', member: '', from: '', to: '' } });
    const timeOut = undoFocusPlan('u1', items, { ...all, from: '2099-01-01T00:00' }, true);
    expect(timeOut).toEqual({ kind: 'refilter', filters: { ...all, task: 't1' } });
  });

  it('列表里没有（最近 200 条外）：列表上方说一句', () => {
    expect(undoFocusPlan('u9', items, all, true)).toEqual({ kind: 'missing' });
    expect(NOT_IN_RECENT).toBe('这处改动不在最近 200 条里');
  });
});

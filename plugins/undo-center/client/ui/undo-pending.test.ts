import { describe, expect, it } from 'vitest';
import {
  finishedKind,
  isAwaitingApproval,
  pendingUndoApproval,
  releaseKind,
  withoutSent,
  withSent,
} from './undo-pending';

describe('撤回发出后到有结果之前算「等待批准」', () => {
  it('状态里带 pendingApprovalId 就算在等，「去批准」用这个编号', () => {
    const item = { pendingApprovalId: 'wt-undo-u1-abc' };
    expect(pendingUndoApproval(item)).toBe('wt-undo-u1-abc');
    expect(isAwaitingApproval(new Set(), item, 'write', 'u1')).toBe(true);
  });

  it('没带编号、带空串或找不到这一条，就不在等，也不出「去批准」', () => {
    expect(pendingUndoApproval({})).toBe('');
    expect(pendingUndoApproval({ pendingApprovalId: ' ' })).toBe('');
    expect(pendingUndoApproval(undefined)).toBe('');
    expect(isAwaitingApproval(new Set(), {}, 'write', 'u1')).toBe(false);
  });

  it('刚点了确认、状态还没带上编号时也算在等，但没有编号不能去批准；同一个编号的恢复点不受牵连', () => {
    const sent = withSent(new Set(), 'write', 'u1');
    expect(isAwaitingApproval(sent, {}, 'write', 'u1')).toBe(true);
    expect(pendingUndoApproval({})).toBe('');
    expect(isAwaitingApproval(sent, {}, 'checkpoint', 'u1')).toBe(false);
    expect(isAwaitingApproval(withoutSent(sent, 'write', 'u1'), {}, 'write', 'u1')).toBe(false);
  });

  it('这一类撤回回了结果就放开界面记的；状态里还带编号的照旧算在等', () => {
    const sent = withSent(withSent(new Set(), 'write', 'u1'), 'checkpoint', 'c1');
    const released = releaseKind(sent, 'write');
    expect(isAwaitingApproval(released, {}, 'write', 'u1')).toBe(false);
    expect(isAwaitingApproval(released, {}, 'checkpoint', 'c1')).toBe(true);
    expect(isAwaitingApproval(released, { pendingApprovalId: 'wt-undo-u1-a' }, 'write', 'u1')).toBe(
      true,
    );
  });

  it('只有撤回和回到恢复点的结果才算这两类有结果', () => {
    expect(finishedKind('undoWrite')).toBe('write');
    expect(finishedKind('undoCheckpoint')).toBe('checkpoint');
    expect(finishedKind('previewUndoCheckpoint')).toBeNull();
    expect(finishedKind('state')).toBeNull();
  });
});

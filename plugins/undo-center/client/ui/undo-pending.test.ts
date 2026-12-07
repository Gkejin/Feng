import { describe, expect, it } from 'vitest';
import {
  finishedKind,
  isAwaitingApproval,
  pendingUndoApproval,
  releaseKind,
  withoutSent,
  withSent,
} from './undo-pending';

const card = (approvalId: string, status = 'pending') => ({ approvalId, status });

describe('撤回发出后到有结果之前算「等待批准」', () => {
  it('审批队列里有这条撤回还没定的卡，就算在等，并能拿到卡的编号', () => {
    const cards = [card('wt-undo-u1-abc'), card('wt-checkpoint-c1-xyz')];
    expect(pendingUndoApproval(cards, 'write', 'u1')).toBe('wt-undo-u1-abc');
    expect(pendingUndoApproval(cards, 'checkpoint', 'c1')).toBe('wt-checkpoint-c1-xyz');
    expect(isAwaitingApproval(new Set(), cards, 'write', 'u1')).toBe(true);
  });

  it('编号只是前缀相近的别条、已经定了的卡都不算', () => {
    const cards = [card('wt-undo-u10-abc'), card('wt-undo-u1-old', 'rejected')];
    expect(pendingUndoApproval(cards, 'write', 'u1')).toBe('');
    expect(isAwaitingApproval(new Set(), cards, 'write', 'u1')).toBe(false);
    expect(pendingUndoApproval(cards, 'checkpoint', 'u10')).toBe('');
  });

  it('刚点了确认、卡还没进队列时也算在等；同一个编号的恢复点不受牵连', () => {
    const sent = withSent(new Set(), 'write', 'u1');
    expect(isAwaitingApproval(sent, [], 'write', 'u1')).toBe(true);
    expect(isAwaitingApproval(sent, [], 'checkpoint', 'u1')).toBe(false);
    expect(isAwaitingApproval(withoutSent(sent, 'write', 'u1'), [], 'write', 'u1')).toBe(false);
  });

  it('这一类撤回回了结果就放开界面记的；队列里还没定的卡照旧算在等', () => {
    const sent = withSent(withSent(new Set(), 'write', 'u1'), 'checkpoint', 'c1');
    const released = releaseKind(sent, 'write');
    expect(isAwaitingApproval(released, [], 'write', 'u1')).toBe(false);
    expect(isAwaitingApproval(released, [], 'checkpoint', 'c1')).toBe(true);
    expect(isAwaitingApproval(released, [card('wt-undo-u1-a')], 'write', 'u1')).toBe(true);
  });

  it('只有撤回和回到恢复点的结果才算这两类有结果', () => {
    expect(finishedKind('undoWrite')).toBe('write');
    expect(finishedKind('undoCheckpoint')).toBe('checkpoint');
    expect(finishedKind('previewUndoCheckpoint')).toBeNull();
    expect(finishedKind('state')).toBeNull();
  });
});

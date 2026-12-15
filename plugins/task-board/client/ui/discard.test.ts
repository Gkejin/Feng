import { describe, expect, it } from 'vitest';
import { needsDiscardConfirm, undoAfterCancel } from './discard';

describe('中断了的件丢掉', () => {
  it('丢掉先原地确认、丢掉后不给撤销；普通的取消照旧直接取消、给撤销', () => {
    const interrupted = { interrupted: { at: 1, worktreePath: 'D:/副本/t1' } };
    const plain = { interrupted: null };
    expect(needsDiscardConfirm(interrupted, 'cancel')).toBe(true);
    expect(needsDiscardConfirm(interrupted, 'release')).toBe(false);
    expect(needsDiscardConfirm(plain, 'cancel')).toBe(false);
    expect(undoAfterCancel(interrupted)).toBe(false);
    expect(undoAfterCancel(plain)).toBe(true);
  });
});

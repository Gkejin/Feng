import { describe, expect, it } from 'vitest';
import { newlyDelivered, snapshotOf } from './progress-changes';

const task = (id: string, status: string) => ({ id, status });

describe('群聊状态条里哪些件刚变成已交回', () => {
  it('在做变成已交回的算', () => {
    const before = snapshotOf('s1', [task('t1', 'claimed'), task('t2', 'open')]);
    expect(newlyDelivered(before, 's1', [task('t1', 'submitted'), task('t2', 'claimed')])).toEqual([
      't1',
    ]);
  });

  it('本来就是已交回、或交回后通过了的不算', () => {
    const before = snapshotOf('s1', [task('t1', 'submitted'), task('t2', 'submitted')]);
    expect(newlyDelivered(before, 's1', [task('t1', 'submitted'), task('t2', 'accepted')])).toEqual(
      [],
    );
  });

  it('切对话后第一次拿到的不算，刚出现就已交回的也不算', () => {
    expect(newlyDelivered(null, 's1', [task('t1', 'submitted')])).toEqual([]);
    const other = snapshotOf('s0', [task('t1', 'claimed')]);
    expect(newlyDelivered(other, 's1', [task('t1', 'submitted')])).toEqual([]);
    const before = snapshotOf('s1', []);
    expect(newlyDelivered(before, 's1', [task('t9', 'submitted')])).toEqual([]);
  });
});

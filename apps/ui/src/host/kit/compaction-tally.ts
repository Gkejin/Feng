/**
 * 压缩次数按记录编号去重：群状态每次推来的是全部历史压缩记录，同一编号只算一次；
 * 单独推来的压缩事件带的编号跟群状态里那条相同，也只算一次。没有编号的记录没法去重，每条照算。
 */

/** 一条压缩记录：哪个成员、记录编号、什么时候压的。 */
export interface CompactionRecord {
  readonly memberId: string;
  readonly id: string;
  readonly at: number;
}

/** 活动存储里跟压缩有关的三份：各成员次数、最近一次的时刻、算过的记录。 */
export interface CompactionTally {
  readonly compacts: Readonly<Record<string, number>>;
  readonly lastCompactAt: Readonly<Record<string, number>>;
  /** 已经算过的「成员|编号」。 */
  readonly seen: ReadonlySet<string>;
}

/** 把一批压缩记录并进已有的计数，算过的编号跳过；返回新的一份，不改传进来的。 */
export function tallyCompactions(
  prev: CompactionTally,
  records: readonly CompactionRecord[],
): CompactionTally {
  const compacts = { ...prev.compacts };
  const lastCompactAt = { ...prev.lastCompactAt };
  const seen = new Set(prev.seen);
  for (const record of records) {
    if (record.memberId === '') continue;
    if (record.id !== '') {
      const key = `${record.memberId}|${record.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    compacts[record.memberId] = (compacts[record.memberId] ?? 0) + 1;
    lastCompactAt[record.memberId] = Math.max(lastCompactAt[record.memberId] ?? 0, record.at);
  }
  return { compacts, lastCompactAt, seen };
}

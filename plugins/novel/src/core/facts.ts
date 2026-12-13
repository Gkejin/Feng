import type { Chapter, Fact, Id } from './types.ts';

export type ChapterOrder = ReadonlyMap<Id, number>;

export function chapterOrderOf(chapters: readonly Pick<Chapter, 'id' | 'idx'>[]): Map<Id, number> {
  return new Map(chapters.map((c) => [c.id, c.idx]));
}

/**
 * 写第 chapterIdx 章时，这条事实是否成立。
 * 引用的章节已不存在时按“没有这个边界”处理，宁可多给资料也不要悄悄丢掉。
 */
export function factVisibleAt(fact: Fact, chapterIdx: number, order: ChapterOrder): boolean {
  if (fact.afterChapterId) {
    const a = order.get(fact.afterChapterId);
    if (a !== undefined && a >= chapterIdx) return false;
  }
  if (fact.untilChapterId) {
    const u = order.get(fact.untilChapterId);
    if (u !== undefined && u < chapterIdx) return false;
  }
  return true;
}

/** 写第 chapterIdx 章时，这条事实是否仍是读者不知道的秘密。 */
export function isSecretAt(fact: Fact, chapterIdx: number, order: ChapterOrder): boolean {
  if (!fact.secret) return false;
  if (!fact.revealAfterChapterId) return true;
  const r = order.get(fact.revealAfterChapterId);
  return r === undefined || r >= chapterIdx;
}

export function factsAt(
  facts: readonly Fact[],
  chapterIdx: number,
  order: ChapterOrder,
  entityId?: Id,
): Fact[] {
  return facts.filter(
    (f) =>
      (entityId === undefined || f.entityId === entityId) && factVisibleAt(f, chapterIdx, order),
  );
}

const STATUS_ATTRS = ['状态', '生死', '存活', '下落', '位置', '所在'];
const DEAD = /死|亡|阵亡|去世|身故|牺牲|遇害|殒/u;
const ABSENT = /失踪|下落不明|离开|不在|远行|被囚|关押/u;

export type PresenceState = 'present' | 'dead' | 'absent';

/** 根据账本判断人物当前是否已死亡或不在场（只看“状态”类属性）。 */
export function presenceOf(facts: readonly Fact[]): { state: PresenceState; fact: Fact | null } {
  for (const f of facts) {
    if (!STATUS_ATTRS.some((a) => f.attribute.includes(a))) continue;
    if (DEAD.test(f.value) && !/假死|未死|没死|诈死/u.test(f.value))
      return { state: 'dead', fact: f };
  }
  for (const f of facts) {
    if (!STATUS_ATTRS.some((a) => f.attribute.includes(a))) continue;
    if (ABSENT.test(f.value)) return { state: 'absent', fact: f };
  }
  return { state: 'present', fact: null };
}

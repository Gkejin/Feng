/**
 * 分工规则「看和改」开着时后端又推来一份规则（重连、别处要了一次）该怎么办：
 * 草稿还和打开时那份一样（没动过）就换成新推来的；改过就留着改到一半的，不被冲掉。
 */
export function draftAfterRulesChange<T>(draft: T, base: T, incoming: T): T {
  return JSON.stringify(draft) === JSON.stringify(base) ? incoming : draft;
}

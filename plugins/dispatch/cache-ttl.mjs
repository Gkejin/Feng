/**
 * 会话静置多久就不值得续用：续用图的是模型那边的上下文缓存，缓存过期了续用旧会话只剩更长的上下文、没有省下的钱。
 * 风接的 DeepSeek 缓存约 12 小时有效，其余各家（Claude、Gemini、Codex 等）按 1 小时算。
 */
const HOUR_MS = 60 * 60 * 1000;

/** 风的成员编号；它的模型缓存保得久。 */
const LONG_CACHE_MEMBERS = new Set(['feng']);

/** 这个成员的会话缓存能保多久（毫秒）。 */
export function cacheTtlMs(memberId) {
  return LONG_CACHE_MEMBERS.has(memberId) ? 12 * HOUR_MS : HOUR_MS;
}

/** 从 lastActiveAt 到 now 静置的时长超过缓存时长，就该开新会话。拿不到上次动静的时刻按还新鲜算。 */
export function cacheExpired(memberId, lastActiveAt, now) {
  if (typeof lastActiveAt !== 'number' || !Number.isFinite(lastActiveAt) || lastActiveAt <= 0) {
    return false;
  }
  return now - lastActiveAt > cacheTtlMs(memberId);
}

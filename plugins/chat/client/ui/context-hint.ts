/** 用到这么多才提醒：平时每条回复下面不挂「占用上下文」的数，普通人看不懂、只会紧张（挑刺 2026-12-01 第 9 条）。 */
export const CONTEXT_HINT_RATIO = 0.8;

/**
 * 这一轮用掉的上下文快满时给一句人话；没满、没有总量或数不对时不说。
 * 满了以后成员会忘掉前面的内容，所以提醒的是「开个新对话」这个能做的动作，不报具体数字。
 */
export function contextHint(used: number, size: number): string | null {
  if (!Number.isFinite(used) || !Number.isFinite(size) || size <= 0 || used < 0) return null;
  const ratio = used / size;
  if (ratio < CONTEXT_HINT_RATIO) return null;
  const percent = Math.min(100, Math.round(ratio * 100));
  // 已经用满时不能再说「快满了」
  const state = percent >= 100 ? '满了' : '快满了';
  return `这段对话${state}（已用 ${String(percent)}%），再聊下去成员会忘掉前面的内容，可以开个新对话接着聊`;
}

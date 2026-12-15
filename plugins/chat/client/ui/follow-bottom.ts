/**
 * 时间线跟不跟着到底（纯函数，走查第 68 条）：停在底部时新内容进来跟着往下走；
 * 人往上翻过就停在原处，不再被拉回底部，给「回到最新」按钮自己点回去。
 *
 * 只看位置判断不够：往上滚的那一下滚动事件还没到，新内容先进来，离底还在跟随距离以内，就又被拉回底部。
 * 所以滚轮、按键这类「要往上看」的动作一来就先不跟；拖滚动条、触屏没有这类动作，按位置往上挪了来判。
 */

/** 离底部这么近就算停在底部：新回复进来、正在回的那条变长时跟着到底。 */
export const FOLLOW_DISTANCE = 80;

export interface ScrollMetrics {
  readonly scrollHeight: number;
  readonly scrollTop: number;
  readonly clientHeight: number;
}

export interface FollowState {
  /** 跟着到底：打开对话时、自己刚发一句、点「回到最新」、自己滚回底部时是。 */
  readonly following: boolean;
  /** 上一次滚动事件时的位置：比它小就是往上挪了。 */
  readonly lastTop: number;
}

export const START_FOLLOW: FollowState = { following: true, lastTop: 0 };

export type FollowIntent = 'up' | 'down' | 'none';

export function distanceFromBottom(metrics: ScrollMetrics): number {
  return Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight);
}

export function isAtBottom(metrics: ScrollMetrics, threshold = FOLLOW_DISTANCE): boolean {
  return distanceFromBottom(metrics) <= threshold;
}

/** 滚轮往上滚（deltaY 小于 0）就是要看前面的。 */
export function wheelIntent(deltaY: number): FollowIntent {
  if (deltaY < 0) return 'up';
  return deltaY > 0 ? 'down' : 'none';
}

const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home']);
const DOWN_KEYS = new Set(['ArrowDown', 'PageDown', 'End']);

/** 在消息列表里按键翻：上箭头、PageUp、Home、Shift+空格往上；输入框里的按键不该传到这里。 */
export function keyIntent(key: string, shift = false): FollowIntent {
  if (UP_KEYS.has(key) || (key === ' ' && shift)) return 'up';
  if (DOWN_KEYS.has(key) || key === ' ') return 'down';
  return 'none';
}

/** 人表示要往上看：马上不跟了，不等滚动事件。往下的动作不改，滚到底了由滚动事件接回来。 */
export function onIntent(state: FollowState, intent: FollowIntent): FollowState {
  return intent === 'up' && state.following ? { ...state, following: false } : state;
}

/**
 * 一次滚动事件：到底了就接着跟；不在底部又往上挪了（拖滚动条、触屏、跳到某条消息）就不跟；
 * 别的情况维持原样（跟着时内容变长、离底一时变远，不算人往上翻）。
 */
export function onScroll(
  state: FollowState,
  metrics: ScrollMetrics,
  threshold = FOLLOW_DISTANCE,
): FollowState {
  const top = metrics.scrollTop;
  if (isAtBottom(metrics, threshold)) {
    return state.following && state.lastTop === top ? state : { following: true, lastTop: top };
  }
  if (top < state.lastTop - 1) {
    return { following: false, lastTop: top };
  }
  return state.lastTop === top ? state : { ...state, lastTop: top };
}

/** 回到底部（打开对话、自己刚发一句、点「回到最新」）：重新跟着。 */
export function followAgain(metrics: ScrollMetrics): FollowState {
  return { following: true, lastTop: metrics.scrollTop };
}

/** 内容变了以后要不要滚到底：只有跟着、又还没贴着底的时候滚；人往上翻着就不动。 */
export function shouldFollow(state: FollowState, metrics: ScrollMetrics): boolean {
  return state.following && distanceFromBottom(metrics) > 1;
}

/** 「回到最新」按钮：人往上翻着（不跟了）、或下面来了新内容时出；对话是空的不出。 */
export function showJumpToLatest(
  state: FollowState,
  hasNew: boolean,
  hasEntries: boolean,
): boolean {
  return hasEntries && (!state.following || hasNew);
}

/** 「已经到最早的了」那条胶囊不常挂（走查第 8 条）：只有还能往前翻时出提示，翻到头就不再出。 */
export function showOlderHint(hasMore: boolean): boolean {
  return hasMore;
}

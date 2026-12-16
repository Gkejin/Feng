// 走查第 8、68 条：往上翻看历史时不被拉回底部，停在底部才跟随，翻着时给「回到最新」；
// 翻到头不再常挂「已经到最早的消息了」。判断抽在 plugins/chat/client/ui/follow-bottom.ts。
import { describe, expect, it } from 'vitest';
import {
  FOLLOW_DISTANCE,
  START_FOLLOW,
  distanceFromBottom,
  followAgain,
  isAtBottom,
  keyIntent,
  onIntent,
  onScroll,
  shouldFollow,
  showJumpToLatest,
  showOlderHint,
  wheelIntent,
} from '../../plugins/chat/client/ui/follow-bottom';

/** 一屏 600 高、内容 3000 高；scrollTop 2400 就是贴底。 */
const at = (scrollTop: number, scrollHeight = 3000) => ({
  scrollHeight,
  scrollTop,
  clientHeight: 600,
});

describe('时间线跟不跟着到底', () => {
  it('离底不超过跟随距离算停在底部', () => {
    expect(distanceFromBottom(at(2400))).toBe(0);
    expect(isAtBottom(at(2400 - FOLLOW_DISTANCE))).toBe(true);
    expect(isAtBottom(at(2400 - FOLLOW_DISTANCE - 1))).toBe(false);
  });

  it('打开对话时跟着；停在底部时新内容进来要滚到底', () => {
    const state = onScroll(START_FOLLOW, at(2400));
    expect(state.following).toBe(true);
    // 新回复把内容撑高了 400，还没滚：该跟上去
    expect(shouldFollow(state, at(2400, 3400))).toBe(true);
    // 已经贴着底就不再滚
    expect(shouldFollow(state, at(2800, 3400))).toBe(false);
  });

  it('滚轮往上一下就不跟了：滚动事件还没到、新内容先进来也不拉回底部', () => {
    const pinned = onScroll(START_FOLLOW, at(2400));
    const up = onIntent(pinned, wheelIntent(-120));
    expect(up.following).toBe(false);
    // 这时离底才 40（还在跟随距离以内），新内容进来照样不跟
    expect(shouldFollow(up, at(2360, 3400))).toBe(false);
    // 往下滚不改主意，滚到底由滚动事件接回来
    expect(onIntent(up, wheelIntent(120))).toBe(up);
  });

  it('拖滚动条往上（没有滚轮动作）：按位置往上挪了来判，不跟了', () => {
    const pinned = onScroll(START_FOLLOW, at(2400));
    const dragged = onScroll(pinned, at(1500));
    expect(dragged.following).toBe(false);
    // 往上翻着停住，过两三秒来了新内容、行高又量了几下：都不拉回底部
    const later = onScroll(dragged, at(1500, 3600));
    expect(later.following).toBe(false);
    expect(shouldFollow(later, at(1500, 3600))).toBe(false);
  });

  it('跟着时内容变长、离底一时变远，不算人往上翻', () => {
    const pinned = onScroll(START_FOLLOW, at(2400));
    expect(onScroll(pinned, at(2400, 3600)).following).toBe(true);
  });

  it('自己滚回底部就重新跟；点「回到最新」也重新跟', () => {
    const away = onScroll(onScroll(START_FOLLOW, at(2400)), at(1000));
    expect(onScroll(away, at(2390)).following).toBe(true);
    expect(followAgain(at(2400)).following).toBe(true);
  });

  it('按键：上箭头、PageUp、Home、Shift+空格往上；下箭头、PageDown、End、空格往下', () => {
    for (const key of ['ArrowUp', 'PageUp', 'Home']) expect(keyIntent(key)).toBe('up');
    expect(keyIntent(' ', true)).toBe('up');
    for (const key of ['ArrowDown', 'PageDown', 'End', ' ']) expect(keyIntent(key)).toBe('down');
    expect(keyIntent('a')).toBe('none');
    expect(wheelIntent(0)).toBe('none');
  });

  it('「回到最新」：往上翻着、或下面来了新内容时出；空对话不出', () => {
    expect(showJumpToLatest({ following: false, lastTop: 0 }, false, true)).toBe(true);
    expect(showJumpToLatest({ following: true, lastTop: 0 }, false, true)).toBe(false);
    expect(showJumpToLatest({ following: true, lastTop: 0 }, true, true)).toBe(true);
    expect(showJumpToLatest({ following: false, lastTop: 0 }, true, false)).toBe(false);
  });

  it('翻到最早不再常挂「已经到最早的消息了」，只有还能往前翻时出提示', () => {
    expect(showOlderHint(true)).toBe(true);
    expect(showOlderHint(false)).toBe(false);
  });
});

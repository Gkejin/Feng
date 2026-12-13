/**
 * 状态栏「更多」的 Esc：里面的「用量」等浮层开着时，Esc 归那一层，
 * 浮层自己收起，「更多」留着；没有浮层开着时才收起「更多」。
 * overlayOpen 在按下那一刻读：浮层收起要等下一次渲染后才退层，这时还算开着。
 */
export function moreClosesOnKey(key: string, overlayOpen: boolean): boolean {
  return key === 'Escape' && !overlayOpen;
}

/** 通知浮层的判断：条目上按哪些键跳过去。 */

/**
 * 条目上按回车或空格跳过去；只认条目自己有焦点的时候。
 * 焦点在条目里的「看过了」按钮上时，这两个键是按那个按钮，不能冒泡上来变成跳转。
 */
export function jumpsOnKey(key: string, onItemItself: boolean): boolean {
  return onItemItself && (key === 'Enter' || key === ' ');
}

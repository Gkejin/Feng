/**
 * 命令面板搜索框里的按键怎么处理：上下键换选中项、回车执行、Tab 不出框。
 * 输入法正在拼字时这几个键都是给输入法选字、上屏用的，面板一概不接。
 */
export type PaletteKey = 'down' | 'up' | 'run' | 'stay';

/** 按下的键对应面板要做的事；不归面板管的回 null。 */
export function paletteKey(key: string, composing: boolean): PaletteKey | null {
  if (composing) return null;
  if (key === 'ArrowDown') return 'down';
  if (key === 'ArrowUp') return 'up';
  if (key === 'Enter') return 'run';
  if (key === 'Tab') return 'stay';
  return null;
}

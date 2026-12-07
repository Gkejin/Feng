/** 左栏对话改名框的按键：回车定下名字（输入法选字时的回车是选字，不算），Esc 放弃，别的键不管。 */
export function renameKeyAction(key: string, composing: boolean): 'commit' | 'cancel' | null {
  if (key === 'Enter') return composing ? null : 'commit';
  if (key === 'Escape') return 'cancel';
  return null;
}

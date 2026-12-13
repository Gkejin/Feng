/**
 * 提示词模板编辑框的正文里按 Esc：没在拼字时收起编辑框；
 * 输入法正在拼字时 Esc 是取消拼字，留给输入法，不把编辑框连同写好的正文一起收掉。
 */
export function cancelsEditor(key: string, composing: boolean): boolean {
  return key === 'Escape' && !composing;
}

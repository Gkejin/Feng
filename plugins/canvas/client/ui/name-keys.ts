/**
 * 新画布起名框里按 Esc：没在拼字时收起起名框；
 * 输入法正在拼字时 Esc 是取消拼字，留给输入法，不把起名框连同打的字一起收掉。
 */
export function cancelsOnKey(key: string, composing: boolean): boolean {
  return key === 'Escape' && !composing;
}

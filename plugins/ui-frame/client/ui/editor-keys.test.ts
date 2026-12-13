import { describe, expect, it } from 'vitest';
import { cancelsEditor } from './editor-keys';

describe('提示词模板编辑框的 Esc', () => {
  it('在正文里用输入法拼字时按 Esc 是取消拼字，不能把整个编辑框收掉、写的正文丢光', () => {
    expect(cancelsEditor('Escape', true)).toBe(false);
  });

  it('没在拼字时 Esc 收起编辑框，别的键不管', () => {
    expect(cancelsEditor('Escape', false)).toBe(true);
    expect(cancelsEditor('Enter', false)).toBe(false);
  });
});

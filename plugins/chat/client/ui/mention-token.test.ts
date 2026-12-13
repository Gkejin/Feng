import { describe, expect, it } from 'vitest';
import { MENTION_ALL, mentionToken } from './mention-token';

describe('点名插进输入框的字（28d6e31）', () => {
  it('名字去掉空格整个能认出来就用名字', () => {
    expect(mentionToken('Claude Code', 'claude')).toBe('ClaudeCode');
    expect(mentionToken('风', 'feng')).toBe('风');
  });

  it('名字带断开符号认不出就退回成员编号', () => {
    expect(mentionToken('帮手、二号', 'h2')).toBe('h2');
  });

  it('名字是空的也退回成员编号', () => {
    expect(mentionToken('', 'x')).toBe('x');
  });

  it('点名所有成员插「所有人」', () => {
    expect(MENTION_ALL).toBe('所有人');
  });
});

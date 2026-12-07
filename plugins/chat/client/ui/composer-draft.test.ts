import { describe, expect, it } from 'vitest';
import { failedSendPlacement } from './composer-draft';

describe('发出去没成，原话放回哪', () => {
  it('还在同一个对话：放回输入框', () => {
    expect(failedSendPlacement('s-a', 's-a')).toBe('box');
  });

  it('等回话那一下切到了别的对话：不落进新对话的框，存回原对话的草稿', () => {
    expect(failedSendPlacement('s-a', 's-b')).toBe('draft');
  });
});

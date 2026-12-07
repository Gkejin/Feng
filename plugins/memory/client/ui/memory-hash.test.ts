import { describe, expect, it } from 'vitest';
import { lineRange, memoryHash, parseMemoryHash } from './memory-hash';

describe('记忆页深链', () => {
  it('写出去的地址读得回来，路径里的斜杠和中文不走样，行号跟着带上', () => {
    const hash = memoryHash('rule', '记忆/文件与目录规范/放置.md', 46);
    expect(hash).not.toContain('记忆/文件');
    expect(parseMemoryHash(hash)).toEqual({
      kind: 'rule',
      value: '记忆/文件与目录规范/放置.md',
      line: 46,
    });
    expect(parseMemoryHash(memoryHash('block', 'Claude Code'))).toEqual({
      kind: 'block',
      value: 'Claude Code',
    });
  });

  it('风的系统提示词的一段也能深链进来：设置里「去记忆管理」就用这个地址', () => {
    expect(parseMemoryHash(`#/memory/feng/${encodeURIComponent('派活固定规矩')}`)).toEqual({
      kind: 'feng',
      value: '派活固定规矩',
    });
    expect(parseMemoryHash(memoryHash('feng', '风的工作方式'))).toEqual({
      kind: 'feng',
      value: '风的工作方式',
    });
  });

  it('只打开记忆页、别的页面、解不开的地址分开认', () => {
    expect(parseMemoryHash('#/memory')).toBeNull();
    expect(parseMemoryHash('#/settings')).toBeUndefined();
    expect(parseMemoryHash('#/memory/rule/%E0%A4%A')).toBeNull();
    expect(parseMemoryHash('#/memory/rule/a/L0')).toEqual({ kind: 'rule', value: 'a' });
  });

  it('按行号选中一整行，超出范围落到最后一行', () => {
    const text = '第一行\n第二行很长\n末行';
    expect(lineRange(text, 2)).toEqual({ start: 4, end: 9 });
    expect(text.slice(lineRange(text, 99).start, lineRange(text, 99).end)).toBe('末行');
    expect(lineRange(text, 0)).toEqual({ start: 0, end: 3 });
  });
});

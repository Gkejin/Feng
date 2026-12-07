import { describe, expect, it } from 'vitest';
import { applyEditsToNormalizedContent, normalizeToLF } from './edit-diff.ts';
import { createEditToolDefinition, type EditOperations } from './edit.ts';

const cwd = process.cwd();

function memoryEditOps(initialText: string) {
  let current = initialText;
  const ops: EditOperations = {
    access: () => Promise.resolve(),
    readFile: () => Promise.resolve(Buffer.from(current, 'utf-8')),
    writeFile: (_absolutePath, text) => {
      current = text;
      return Promise.resolve();
    },
  };
  return { ops, getContent: () => current };
}

describe('edit 唯一性检查', () => {
  it('重叠出现也算重复：ababab 换 abab 报错', () => {
    expect(() =>
      applyEditsToNormalizedContent('ababab', [{ oldText: 'abab', newText: 'X' }], '/work/a.txt'),
    ).toThrow(/must be unique/);
  });

  it('重叠出现经 edit 工具也报错，文件保持原样', async () => {
    const { ops, getContent } = memoryEditOps('ababab');
    const tool = createEditToolDefinition(cwd, { operations: ops });

    await expect(
      tool.execute(
        'call-overlap',
        { path: '/work/a.txt', edits: [{ oldText: 'abab', newText: 'X' }] },
        undefined,
        undefined,
      ),
    ).rejects.toThrow(/must be unique/);
    expect(getContent()).toBe('ababab');
  });

  it('不重叠的多处仍报错', () => {
    expect(() =>
      applyEditsToNormalizedContent(
        'foo bar foo',
        [{ oldText: 'foo', newText: 'baz' }],
        '/work/a.txt',
      ),
    ).toThrow(/must be unique/);
  });

  it('唯一匹配照常替换', () => {
    const { newContent } = applyEditsToNormalizedContent(
      'hello abab world',
      [{ oldText: 'abab', newText: 'X' }],
      '/work/a.txt',
    );
    expect(newContent).toBe('hello X world');
  });

  it('CRLF 文件唯一匹配照常替换，未碰的行保留 CRLF', async () => {
    const { ops, getContent } = memoryEditOps('first abab\r\nsecond line\r\n');
    const tool = createEditToolDefinition(cwd, { operations: ops });

    await tool.execute(
      'call-crlf',
      { path: '/work/crlf.txt', edits: [{ oldText: 'abab', newText: 'X' }] },
      undefined,
      undefined,
    );
    expect(getContent()).toBe('first X\r\nsecond line\r\n');
  });

  it('模糊匹配按归一化后的文字计数：归一化后重叠也报错', () => {
    // 文件里是智能引号，要替换的文字是 ASCII 引号；归一化后两处 "ab"ab 重叠。
    expect(() =>
      applyEditsToNormalizedContent(
        '“ab“ab“ab',
        [{ oldText: '"ab"ab', newText: 'X' }],
        '/work/a.txt',
      ),
    ).toThrow(/must be unique/);
  });

  it('模糊匹配唯一命中照常替换', () => {
    const { newContent } = applyEditsToNormalizedContent(
      'He said “ab” here',
      [{ oldText: 'He said "ab" here', newText: 'X' }],
      '/work/a.txt',
    );
    expect(newContent).toBe('X');
  });
});

describe('edit 唯一性计数按实际用的文字', () => {
  it('原文里唯一、归一化后会重复时不报重复（精确路按原文计）', () => {
    // oldText 带行尾空格，原文里只出现一次；模糊归一化后会匹配到两行。
    const content = 'ab \nab\n';
    expect(() =>
      applyEditsToNormalizedContent(
        normalizeToLF(content),
        [{ oldText: 'ab \n', newText: 'X' }],
        '/work/a.txt',
      ),
    ).not.toThrow();
  });
});

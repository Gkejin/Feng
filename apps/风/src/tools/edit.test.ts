import { describe, expect, it } from 'vitest';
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

describe('edit 工具内容守卫', () => {
  it('newText 带截断提示时拒改，文件不变', async () => {
    const { ops, getContent } = memoryEditOps('before text\n');
    const tool = createEditToolDefinition(cwd, { operations: ops });
    const hint = `[${3} more lines in file. Use offset=${4} to continue.]`;

    await expect(
      tool.execute(
        'call-hint',
        { path: '/work/a.txt', edits: [{ oldText: 'before', newText: `before ${hint}` }] },
        undefined,
        undefined,
      ),
    ).rejects.toThrow(/Refusing to edit.*edits\[0\].newText.*offset/);
    expect(getContent()).toBe('before text\n');
  });

  it('正常替换照过', async () => {
    const { ops, getContent } = memoryEditOps('before text\n');
    const tool = createEditToolDefinition(cwd, { operations: ops });

    await tool.execute(
      'call-ok',
      { path: '/work/a.txt', edits: [{ oldText: 'before', newText: 'after' }] },
      undefined,
      undefined,
    );
    expect(getContent()).toBe('after text\n');
  });
});

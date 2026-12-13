import { describe, expect, it } from 'vitest';
import { resolveToCwd } from './path-utils.ts';
import { createWriteToolDefinition, type WriteOperations } from './write.ts';

const cwd = process.cwd();
const abs = (p: string) => resolveToCwd(p, cwd);

function memoryWriteOps(initial = new Map<string, string>()) {
  const files = initial;
  const ops: WriteOperations = {
    mkdir: () => Promise.resolve(),
    writeFile: (absolutePath, text) => {
      files.set(absolutePath, text);
      return Promise.resolve();
    },
    stat: (absolutePath) => {
      const text = files.get(absolutePath);
      if (text === undefined) {
        const error = new Error('file not found') as NodeJS.ErrnoException;
        error.code = 'ENOENT';
        throw error;
      }
      return Promise.resolve({ size: Buffer.byteLength(text, 'utf-8') });
    },
  };
  return { ops, files };
}

describe('write 工具内容守卫', () => {
  it('带读工具截断提示的内容拒写，不落盘', async () => {
    const { ops, files } = memoryWriteOps();
    const tool = createWriteToolDefinition(cwd, { operations: ops });
    const hint = `[${17} more lines in file. Use offset=${18} to continue.]`;
    const content = `const a = 1;
${hint}
const b = 2;`;

    await expect(
      tool.execute('call-hint', { path: '/work/script.cjs', content }, undefined, undefined),
    ).rejects.toThrow(/Refusing to write.*line 2.*offset/);
    expect(files.has(abs('/work/script.cjs'))).toBe(false);
  });

  it('带 shell 留头尾省略标记的内容拒写', async () => {
    const { ops, files } = memoryWriteOps();
    const tool = createWriteToolDefinition(cwd, { operations: ops });
    const marker = '[' + '... middle omitted ...' + ']';

    await expect(
      tool.execute(
        'call-shell',
        {
          path: '/work/shell.txt',
          content: `head
${marker}
tail`,
        },
        undefined,
        undefined,
      ),
    ).rejects.toThrow(/Refusing to write.*middle omitted/);
    expect(files.has(abs('/work/shell.txt'))).toBe(false);
  });

  it('正常内容照写', async () => {
    const { ops, files } = memoryWriteOps();
    const tool = createWriteToolDefinition(cwd, { operations: ops });

    await tool.execute(
      'call-ok',
      {
        path: '/work/new.txt',
        content: `hello
world
`,
      },
      undefined,
      undefined,
    );
    expect(files.get(abs('/work/new.txt'))).toBe(`hello
world
`);
  });

  it('整篇覆盖到不足原文件一半时拒写，并提示改用 edit', async () => {
    const { ops, files } = memoryWriteOps(new Map([[abs('/work/big.txt'), 'a'.repeat(1000)]]));
    const tool = createWriteToolDefinition(cwd, { operations: ops });

    await expect(
      tool.execute(
        'call-shrink',
        { path: '/work/big.txt', content: 'short' },
        undefined,
        undefined,
      ),
    ).rejects.toThrow(/Refusing to overwrite.*less than half.*edit tool/);
    expect(files.get(abs('/work/big.txt'))).toBe('a'.repeat(1000));
  });

  it('显式 allowLargeShrink 后大幅缩短照写', async () => {
    const { ops, files } = memoryWriteOps(new Map([[abs('/work/big.txt'), 'a'.repeat(1000)]]));
    const tool = createWriteToolDefinition(cwd, { operations: ops });

    await tool.execute(
      'call-allow',
      { path: '/work/big.txt', content: 'short', allowLargeShrink: true },
      undefined,
      undefined,
    );
    expect(files.get(abs('/work/big.txt'))).toBe('short');
  });
});

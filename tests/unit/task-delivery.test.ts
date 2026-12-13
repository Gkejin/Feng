import { describe, expect, it, vi } from 'vitest';
import { collectDelivery } from '../../plugins/dispatch/delivery.mjs';
import {
  buildArtifacts,
  deliveryLocation,
  MAX_NEW_FILE_BYTES,
  safeRelativePath,
} from '../../packages/contracts/src/index';

describe('本次交付收集', () => {
  it('只收工作目录内的新文件，按扩展名标类型并由程序拼出绝对位置', () => {
    expect(safeRelativePath('docs/../docs/交付.md')).toBe('docs/交付.md');
    expect(safeRelativePath('../outside.md')).toBe('');
    expect(safeRelativePath('D:/outside.md')).toBe('');
    expect(
      buildArtifacts('D:/副本/t1', [
        'docs/交付.md',
        'docs/交付.md',
        '../outside.md',
        'images/图.png',
      ]),
    ).toEqual([
      {
        path: 'docs/交付.md',
        absolutePath: 'D:\\副本\\t1\\docs\\交付.md',
        type: '文档',
        description: '程序从工作目录收集的新文档',
      },
      {
        path: 'images/图.png',
        absolutePath: 'D:\\副本\\t1\\images\\图.png',
        type: '图片',
        description: '程序从工作目录收集的新图片',
      },
    ]);
  });

  it('git 收改动和差异，新文件只经受控读接口补内容；二进制不展开', async () => {
    const git = vi.fn((args: string[]) =>
      Promise.resolve(args[0] === 'diff' && args.includes('src/a.ts') ? '@@ -1 +1 @@\n-a\n+b' : ''),
    );
    const readText = vi.fn((path: string) =>
      Promise.resolve(path.endsWith('.png') ? '\0PNG' : '第一行\n第二行'),
    );
    const result = await collectDelivery({
      changedFiles: ['src/a.ts', 'docs/交付.md', 'images/图.png'],
      addedFiles: ['docs/交付.md', 'images/图.png'],
      root: 'D:/副本/t1',
      base: 'base-1',
      git,
      size: () => Promise.resolve(10),
      readText,
    });
    expect(result.changedFiles).toEqual(['src/a.ts', 'docs/交付.md', 'images/图.png']);
    expect(result.artifacts.map((item) => item.type)).toEqual(['文档', '图片']);
    expect(result.diffs).toMatchObject({
      'src/a.ts': '@@ -1 +1 @@\n-a\n+b',
      'docs/交付.md': '+第一行\n+第二行',
      'images/图.png': '（二进制新文件，不展开内容）\n',
    });
    expect(readText).toHaveBeenCalledTimes(2);
  });

  it('差异超限明确截断；打开或复制位置只认本次改动清单内的文件', async () => {
    const result = await collectDelivery({
      changedFiles: ['a.md'],
      addedFiles: ['a.md'],
      root: 'D:/副本/t1',
      base: '',
      git: () => Promise.resolve(''),
      size: () => Promise.resolve(1),
      readText: () => Promise.resolve('x'.repeat(40_000)),
    });
    expect(result.diffs['a.md']).toContain('差异过长，已截断');
    expect(result.diffs['a.md']!.length).toBeLessThan(40_000);
    const task = {
      repoPath: 'D:/仓库',
      workspace: { path: 'D:/副本/t1' },
      submission: { changedFiles: ['docs/a.md'] },
    };
    expect(deliveryLocation(task, 'docs/a.md')?.absolutePath).toBe('D:\\副本\\t1\\docs\\a.md');
    expect(deliveryLocation(task, 'docs/没交.md')).toBeNull();
    expect(deliveryLocation(task, '../outside.md')).toBeNull();
  });

  it('超过大小上限的新文件不读内容，交付里只写一句说明；没超过的照旧展开', async () => {
    const readText = vi.fn(() => Promise.resolve('第一行'));
    const bytes = MAX_NEW_FILE_BYTES + 1;
    const result = await collectDelivery({
      changedFiles: ['media/包.zip', 'docs/交付.md'],
      addedFiles: ['media/包.zip', 'docs/交付.md'],
      root: 'D:/副本/t1',
      base: '',
      git: () => Promise.resolve(''),
      size: (path: string) => Promise.resolve(path.includes('包.zip') ? bytes : 10),
      readText,
    });
    expect(readText).toHaveBeenCalledTimes(1);
    expect(readText).toHaveBeenCalledWith('docs/交付.md');
    expect(result.diffs['media/包.zip']).toBe(
      `（新文件 ${Math.ceil(bytes / 1024)} KB，太大不展开）\n`,
    );
    expect(result.diffs['docs/交付.md']).toBe('+第一行');
  });
});

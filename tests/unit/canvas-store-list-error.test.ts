import { describe, expect, it } from 'vitest';

/** 只够 listCanvases 用：画布目录的列目录动作（真实实现是 ScopedFs）。 */
interface ListFs {
  list(path: string): Promise<string[]>;
}

interface CanvasSummary {
  name: string;
  updatedAt: string;
}

type ListResult = { ok: false; error: string } | CanvasSummary[];

const storeUrl = new URL('../../plugins/canvas/server/store.mjs', import.meta.url).href;
const { listCanvases } = (await import(storeUrl)) as {
  listCanvases: (fs: ListFs, root: string) => Promise<ListResult>;
};

describe('listCanvases：目录读不出来', () => {
  it('fs.list 抛错时回 ok:false 并带原因，不吞成空表', async () => {
    const fs: ListFs = {
      list() {
        return Promise.reject(new Error('EACCES: 画布目录不可读'));
      },
    };
    const result = await listCanvases(fs, 'D:/画布');
    expect(Array.isArray(result)).toBe(false);
    if (Array.isArray(result)) return;
    expect(result.ok).toBe(false);
    expect(result.error).toContain('EACCES');
  });

  it('目录能列但一个画布都没有时回空表', async () => {
    const fs: ListFs = { list: () => Promise.resolve([]) };
    expect(await listCanvases(fs, 'D:/画布')).toEqual([]);
  });
});

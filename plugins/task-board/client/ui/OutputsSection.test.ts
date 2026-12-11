import { describe, expect, it } from 'vitest';
import { outputRows, outputsGroupShown } from './OutputsSection';
import type { CenterTaskItem } from './session';

/** 只摆 outputRows 读得到的几项，别的字段留空，省得一份假数据摊几十行。 */
function task(
  id: string,
  updatedAt: number,
  artifacts: readonly { path: string; description?: string }[],
  status = 'completed',
): CenterTaskItem {
  return {
    id,
    title: `任务 ${id}`,
    status,
    updatedAt,
    artifacts: artifacts.map((item) => ({
      path: item.path,
      absolutePath: `D:/交付/${item.path}`,
      type: '文件',
      description: item.description ?? '',
    })),
  } as unknown as CenterTaskItem;
}

describe('右栏生成文件组：交付产物行', () => {
  it('作废的任务不算，没有产物的也不算', () => {
    const rows = outputRows([
      task('done', 300, [{ path: 'docs/交付.md' }]),
      task('cancelled', 400, [{ path: 'docs/作废.md' }], 'cancelled'),
      task('empty', 500, []),
    ]);
    expect(rows.map((row) => row.taskId)).toEqual(['done']);
  });

  it('两件按 updatedAt 新的在前', () => {
    const rows = outputRows([
      task('old', 100, [{ path: 'a/旧的.md' }]),
      task('new', 200, [{ path: 'b/新的.md' }]),
    ]);
    expect(rows.map((row) => row.taskId)).toEqual(['new', 'old']);
  });

  it('文件名取路径最后一段，反斜杠也认', () => {
    const rows = outputRows([
      task('t', 100, [{ path: 'docs/子目录/交付说明.md' }, { path: 'reports\\2026\\月报.pdf' }]),
    ]);
    expect(rows.map((row) => row.name)).toEqual(['交付说明.md', '月报.pdf']);
  });

  it('一份生成文件都没有就整组不露，有一份就露出来', () => {
    expect(outputsGroupShown(outputRows([]))).toBe(false);
    expect(outputsGroupShown(outputRows([task('t1', 1, [], 'completed')]))).toBe(false);
    expect(outputsGroupShown(outputRows([task('t1', 1, [{ path: 'out/报告.md' }])]))).toBe(true);
  });
});

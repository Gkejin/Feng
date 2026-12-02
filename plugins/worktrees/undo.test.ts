import { describe, expect, it } from 'vitest';
import { lineDiffCounts, toUndoItem } from './undo.mjs';

const base = {
  id: 'undo-1',
  worktreeId: 'wt-1',
  taskId: 'task-1',
  memberId: '陈默',
  path: 'D:/copy/src/a.ts',
  relativePath: 'src/a.ts',
  risk: 'danger',
  state: 'available',
  reason: '',
  createdAt: 1,
  deadline: 2,
  undoneAt: null,
} as const;

/** 只关心行数，其余字段按一条可用的撤销记录补齐。 */
function makeItem(
  kind: 'create' | 'overwrite' | 'delete',
  beforeText: string | null,
  afterText: string,
) {
  return toUndoItem({
    ...base,
    kind,
    beforeText,
    afterText,
    beforeHash: beforeText === null ? null : 'before-hash',
    afterHash: 'after-hash',
  });
}

describe('工作副本撤销条目的增删行数', () => {
  it('覆盖时改一行算一增一删', () => {
    const item = makeItem('overwrite', 'a\nb\nc\n', 'a\nB\nc\n');
    expect(item['added']).toBe(1);
    expect(item['removed']).toBe(1);
  });

  it('新建三行文件只算新增', () => {
    const item = makeItem('create', null, 'x\ny\nz\n');
    expect(item['added']).toBe(3);
    expect(item['removed']).toBe(0);
  });

  it('删除两行文件只算删除', () => {
    const item = makeItem('delete', 'a\nb\n', '');
    expect(item['added']).toBe(0);
    expect(item['removed']).toBe(2);
  });

  it('二进制文件不写行数', () => {
    const item = makeItem('overwrite', 'a\u0000b\n', 'a\u0000c\n');
    expect(item['added']).toBeUndefined();
    expect(item['removed']).toBeUndefined();
  });

  it('超过 2MB 的文件不写行数', () => {
    const big = `${'x'.repeat(1024 * 1024 + 1)}\n`.repeat(2);
    expect(lineDiffCounts(big, big)).toBeNull();
    const item = makeItem('overwrite', big, big);
    expect(item['added']).toBeUndefined();
    expect(item['removed']).toBeUndefined();
  });

  it('公共前后缀不重复计数，CRLF 与 LF 的同一行不算改动', () => {
    expect(lineDiffCounts('a\r\nb\r\nc\r\n', 'a\nb\nc\n')).toEqual({ added: 0, removed: 0 });
    expect(lineDiffCounts('a\nb\nc\nd\n', 'a\nc\nd\n')).toEqual({ added: 0, removed: 1 });
    expect(lineDiffCounts('', 'a\nb\n')).toEqual({ added: 2, removed: 0 });
    expect(lineDiffCounts('a\nb\n', 'a\nb\n')).toEqual({ added: 0, removed: 0 });
  });
});

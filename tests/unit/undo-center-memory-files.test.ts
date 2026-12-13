import { describe, expect, it } from 'vitest';
import type { MemoryUndoItem } from '@feng/contracts';
import {
  isMemoryFileItem,
  MEMORY_FILE_CONFIRM,
  memoryItemLine,
  restoreFilePayload,
} from '../../plugins/undo-center/client/ui/memory-files';

function fileItem(overrides: Partial<MemoryUndoItem> = {}): MemoryUndoItem {
  return {
    kind: 'file',
    blockId: 'file:v3',
    label: '通用记忆.md',
    version: 3,
    actor: 'memory',
    createdAt: 1,
    beforeText: '原来的开头',
    afterText: '',
    deleted: false,
    path: 'D:/我的/通用记忆.md',
    versionId: 'v3',
    excerpt: '原来的开头',
    ...overrides,
  };
}

describe('撤回中心「记忆」一节的文件旧版', () => {
  it('认出文件条目：要有路径和旧版编号', () => {
    expect(isMemoryFileItem(fileItem())).toBe(true);
    expect(isMemoryFileItem(fileItem({ versionId: '' }))).toBe(false);
    expect(isMemoryFileItem(fileItem({ kind: 'note' }))).toBe(false);
  });

  it('文件条目写路径和开头片段，空的写明', () => {
    expect(memoryItemLine(fileItem())).toBe('D:/我的/通用记忆.md：原来的开头');
    expect(memoryItemLine(fileItem({ excerpt: '', beforeText: '' }))).toBe(
      'D:/我的/通用记忆.md（上一版是空的）',
    );
  });

  it('便签照旧：删掉的、改成空白的、普通改动', () => {
    const note = { ...fileItem(), kind: 'note' as const, label: '周报口径' };
    expect(memoryItemLine({ ...note, deleted: true })).toBe('删掉了便签《周报口径》');
    expect(memoryItemLine({ ...note, afterText: '' })).toBe('（改成了空白）');
    expect(memoryItemLine({ ...note, afterText: '新的写法' })).toBe('新的写法');
  });

  it('回到上一版调记忆插件的 restoreFileVersion，带上现在这份的版本号，不走工作副本审批', () => {
    expect(restoreFilePayload(fileItem(), 'sha-now', 'r1')).toEqual({
      op: 'restoreFileVersion',
      path: 'D:/我的/通用记忆.md',
      versionId: 'v3',
      documentVersion: 'sha-now',
      requestId: 'r1',
    });
    expect(MEMORY_FILE_CONFIRM).toContain('还能再换回来');
  });
});

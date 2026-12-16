import { describe, expect, it } from 'vitest';
import {
  deleteButtonText,
  deletedNoteOf,
  deletedNoticeText,
  deleteFailedText,
  DELETE_CONFLICT_TEXT,
  restoreFailedText,
} from './note-delete';

describe('记忆页删除便签', () => {
  it('按钮只写「删除便签」，有没有改动都一样（走查 84）', () => {
    expect(deleteButtonText()).toBe('删除便签');
  });

  it('删后提示写便签名和去哪找回', () => {
    expect(deletedNoticeText('周报口径')).toBe(
      '已删掉便签《周报口径》，撤回中心「记忆」里也能找回',
    );
    expect(deletedNoticeText(' ')).toBe('已删掉便签《没起名的便签》，撤回中心「记忆」里也能找回');
  });

  it('冲突、失败、找回没成各有一句', () => {
    expect(DELETE_CONFLICT_TEXT).toBe('这条便签刚被别处改过，刷新后再删');
    expect(deleteFailedText('找不到这条便签，可能已经删了')).toBe(
      '没能删除便签：找不到这条便签，可能已经删了。再点一次「删除便签」试试',
    );
    expect(deleteFailedText('')).toBe('没能删除便签：没收到原因。再点一次「删除便签」试试');
    expect(restoreFailedText('周报口径', '版本对不上')).toBe(
      '没能找回便签《周报口径》：版本对不上。到撤回中心「记忆」里再试',
    );
  });

  it('删除回执里取删后的版本号，撤回要带它', () => {
    expect(deletedNoteOf({ block: { version: 5 } }, 'b1', '周报口径')).toEqual({
      blockId: 'b1',
      label: '周报口径',
      version: 5,
    });
    expect(deletedNoteOf({ change: { version: 6 } }, 'b1', '周报口径')?.version).toBe(6);
    expect(deletedNoteOf({}, 'b1', '周报口径')).toBeNull();
  });
});

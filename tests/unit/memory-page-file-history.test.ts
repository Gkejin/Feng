import { describe, expect, it } from 'vitest';
import {
  clearConfirmText,
  collapseDiff,
  fileVersionSummary,
  lineDiff,
  needsClearConfirm,
  RESTORE_VERSION_CONFIRM,
  SAVE_CONFLICT_TEXT,
} from '../../plugins/memory/client/ui/model';

describe('记忆页文件修改记录和按行对比', () => {
  it('按行对比：改了一行算少一行、多一行，没变的照列', () => {
    expect(lineDiff('甲\n乙\n丙', '甲\n丁\n丙')).toEqual([
      { kind: 'same', text: '甲' },
      { kind: 'removed', text: '乙' },
      { kind: 'added', text: '丁' },
      { kind: 'same', text: '丙' },
    ]);
    expect(lineDiff('', '新')).toEqual([{ kind: 'added', text: '新' }]);
  });

  it('没变的行只留改动前后各 3 行，中间折起来写几行', () => {
    const before = Array.from({ length: 12 }, (_, i) => `第 ${i} 行`).join('\n');
    const after = before.replace('第 6 行', '改过的第 6 行');
    const collapsed = collapseDiff(lineDiff(before, after));
    expect(collapsed[0]).toEqual({ kind: 'gap', count: 3 });
    expect(collapsed.filter((line) => line.kind === 'gap')).toEqual([
      { kind: 'gap', count: 3 },
      { kind: 'gap', count: 2 },
    ]);
    expect(collapsed.some((line) => line.kind === 'added' && line.text === '改过的第 6 行')).toBe(
      true,
    );
  });

  it('一版的摘要写几行几字', () => {
    expect(fileVersionSummary({ lines: 12, chars: 340 })).toBe('12 行，340 字');
  });
});

describe('清空确认和冲突提示', () => {
  it('原来有内容、要存成空的才确认', () => {
    expect(needsClearConfirm('有内容', '  ')).toBe(true);
    expect(needsClearConfirm('', '')).toBe(false);
    expect(needsClearConfirm('有内容', '改了')).toBe(false);
    expect(clearConfirmText('通用记忆.md')).toBe(
      '这会清空《通用记忆.md》。原来的内容会留在修改记录里，可以找回。',
    );
  });

  it('冲突说清被别处改过，回到某一版说清还能换回来', () => {
    expect(SAVE_CONFLICT_TEXT).toBe('这份在你改的时候被别处改过了（可能是成员或另一个窗口）');
    expect(RESTORE_VERSION_CONFIRM).toContain('还能再换回来');
  });
});

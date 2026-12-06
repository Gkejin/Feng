import { describe, expect, it } from 'vitest';
import { mergeUndoPage, moreUndoText } from './UndoCenter';

const rows = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => ({ id: `u${from + index}` }));

describe('撤回中心：还有 N 条更早的记录', () => {
  it('总数 250、已显示 200：写「还有 50 条更早的记录」', () => {
    expect(moreUndoText(250, 200)).toBe('还有 50 条更早的记录');
  });

  it('全部显示完不出这行', () => {
    expect(moreUndoText(250, 250)).toBe('');
    expect(moreUndoText(0, 0)).toBe('');
    expect(moreUndoText(120, 120)).toBe('');
  });
});

describe('撤回中心：按页拼回已显示的记录', () => {
  it('更早的一页接在 offset 处，凑满总数后不再写「还有」', () => {
    const merged = mergeUndoPage(rows(0, 200), rows(200, 250), 200);
    expect(merged.map((item) => item.id)).toEqual(rows(0, 250).map((item) => item.id));
    expect(moreUndoText(250, merged.length)).toBe('');
  });

  it('翻出更早的之后又来第 0 页：最前面那段换新，更早的留着，同一条只留一份', () => {
    const shown = rows(0, 250);
    // 新来一条 n0，第 0 页挤出原来的第 200 条之前的最后一条 u199。
    const page0 = [{ id: 'n0' }, ...rows(0, 199)];
    const merged = mergeUndoPage(shown, page0, 0);
    expect(merged.map((item) => item.id)).toEqual([
      'n0',
      ...rows(0, 199).map((item) => item.id),
      ...rows(199, 250).map((item) => item.id),
    ]);
  });

  it('只看过第 0 页时第 0 页整段换掉', () => {
    const merged = mergeUndoPage(rows(0, 3), [{ id: 'u1' }, { id: 'u2' }], 0);
    expect(merged.map((item) => item.id)).toEqual(['u1', 'u2']);
  });
});

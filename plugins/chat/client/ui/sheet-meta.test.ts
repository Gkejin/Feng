import { describe, expect, it } from 'vitest';
import { sheetMetaTier, shortMembersLabel } from './sheet-meta';

describe('页头副行：成员名缩写', () => {
  it('没有成员给空串', () => {
    expect(shortMembersLabel([])).toBe('');
  });

  it('只有一位原样显示全名，不写「等 1 人」', () => {
    expect(shortMembersLabel(['假成员（M5）'])).toBe('假成员（M5）');
  });

  it('多位收成「第一位等 N 人」，第一位保留括号里的编号', () => {
    expect(shortMembersLabel(['假成员（M5）', '陈明远', '林晓雨'])).toBe('假成员（M5）等 3 人');
  });
});

describe('页头副行：让位档位', () => {
  it('完整副行放得下就用全列成员名', () => {
    expect(sheetMetaTier(400, 380)).toBe('roomy');
  });

  it('刚好放得下也算全列', () => {
    expect(sheetMetaTier(380, 380)).toBe('roomy');
  });

  it('完整副行放不下就收短成员名', () => {
    expect(sheetMetaTier(280, 381)).toBe('compact');
  });
});

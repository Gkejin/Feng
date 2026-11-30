import { describe, expect, it } from 'vitest';
import { EDIT_CHOICES, hasSubmissionFields, splitPaths } from './fields';

const card = {
  why: '字段改名会让这三页 404',
  ifNot: '不改会一直 404',
  alternative: '先在工作副本里预演',
};

describe('审批签条的固定选项与可提交条件', () => {
  it('三样理由字段缺一样就不给出可提交状态', () => {
    expect(hasSubmissionFields(card)).toBe(true);
    expect(hasSubmissionFields({ ...card, why: '' })).toBe(false);
    expect(hasSubmissionFields({ ...card, alternative: '   ' })).toBe(false);
  });

  it('固定选项的文字和后端 EDIT_OPTIONS 一一对应', () => {
    expect(EDIT_CHOICES.map((item) => item.value)).toEqual(['改路径', '改参数', '缩小到指定文件']);
    expect(EDIT_CHOICES.map((item) => item.label)).toEqual([
      '换个路径',
      '换个参数',
      '只动这几个文件',
    ]);
  });

  it('路径输入按逗号、顿号、换行拆成数组，空项丢掉', () => {
    expect(splitPaths(' C:/a/x.md 、C:/a/y.md，\nC:/a/z.md ')).toEqual([
      'C:/a/x.md',
      'C:/a/y.md',
      'C:/a/z.md',
    ]);
    expect(splitPaths('   ')).toEqual([]);
  });
});

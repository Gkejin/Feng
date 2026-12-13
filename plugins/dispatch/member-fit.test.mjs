import { describe, expect, it } from 'vitest';
import { isCodeTask, memberFitDuty } from './member-fit.mjs';

describe('算不算代码活', () => {
  it('类型写着代码、脚本、测试的算', () => {
    expect(isCodeTask({ taskType: '代码', readOnly: true, writeScope: [] })).toBe(true);
    expect(isCodeTask({ taskType: '脚本', readOnly: true, writeScope: [] })).toBe(true);
    expect(isCodeTask({ taskType: '测试', readOnly: true, writeScope: [] })).toBe(true);
  });

  it('要往仓库里写文件、又不是只读的算', () => {
    expect(isCodeTask({ taskType: '未分类', writeScope: ['src'], readOnly: false })).toBe(true);
    expect(isCodeTask({ taskType: '未分类', writeScope: [], readOnly: false })).toBe(false);
    expect(isCodeTask({ taskType: '未分类', writeScope: ['src'], readOnly: true })).toBe(false);
  });

  it('系统环境、看图、调研这类不算', () => {
    expect(isCodeTask({ taskType: '调研', readOnly: true, writeScope: [] })).toBe(false);
    expect(isCodeTask(undefined)).toBe(false);
  });
});

describe('挑成员前的候选过滤', () => {
  const memberIds = ['marvis', 'claude', 'feng', 'codex'];

  it('代码活只留风，Marvis 和 Claude 成员都划掉', () => {
    expect(
      memberFitDuty(
        { taskType: '代码', readOnly: true, writeScope: [] },
        { memberIds, available: memberIds },
      ),
    ).toEqual({ marvis: false, claude: false, codex: false });
  });

  it('要写文件的活也照代码派，只剩风', () => {
    expect(
      memberFitDuty(
        { taskType: '未分类', writeScope: ['src'], readOnly: false },
        { memberIds, available: null },
      ),
    ).toEqual({ marvis: false, claude: false, codex: false });
  });

  it('点了名的不划：点名谁就按谁派', () => {
    expect(
      memberFitDuty(
        { taskType: '代码', readOnly: true, writeScope: [] },
        { memberId: 'marvis', memberIds, available: memberIds },
      ),
    ).toEqual({});
  });

  it('不写代码的活不按类型划，但本机名单里没有的不进候选', () => {
    expect(
      memberFitDuty(
        { taskType: '看图', readOnly: true, writeScope: [] },
        { memberIds, available: ['marvis', 'feng'] },
      ),
    ).toEqual({ claude: false, codex: false });
  });

  it('本机名单读不到就只按类型划，不把人全划掉', () => {
    expect(
      memberFitDuty(
        { taskType: '看图', readOnly: true, writeScope: [] },
        { memberIds, available: null },
      ),
    ).toEqual({});
  });
});

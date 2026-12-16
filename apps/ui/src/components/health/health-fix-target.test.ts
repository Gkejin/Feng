import { describe, expect, it } from 'vitest';
import type { HealthRowView } from '../../host/contracts/health';
import { fixTargetOf } from './health-fix-target';

function row(overrides: Partial<HealthRowView>): HealthRowView {
  return {
    id: 'model',
    label: '主会话的模型',
    level: 'required',
    status: '有问题',
    line: '主会话的模型连不上：连接被拒绝。修法：去设置 > 模型服务看看',
    fix: '去设置 > 模型服务看看',
    checks: [],
    ...overrides,
  };
}

describe('体检行的修法能直达设置的，给「去设置 > 模型服务」按钮', () => {
  it('模型连不上、修法写着模型服务：落到设置的模型服务', () => {
    expect(fixTargetOf(row({}))).toEqual({
      label: '去设置 > 模型服务',
      targetId: 'models.services',
    });
    expect(fixTargetOf(row({ id: 'feng-model', label: '风的模型' }))?.targetId).toBe(
      'models.services',
    );
  });

  it('连得上、没查、修法不提模型服务的行不给', () => {
    expect(fixTargetOf(row({ status: '正常', fix: null }))).toBeNull();
    expect(fixTargetOf(row({ status: '查不了', fix: null }))).toBeNull();
    expect(fixTargetOf(row({ id: 'git', fix: '装好 Git 以后点「重新检查」' }))).toBeNull();
  });
});

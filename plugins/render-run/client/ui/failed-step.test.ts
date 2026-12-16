import { describe, expect, it } from 'vitest';
import { failedStepSummary, type StepView } from './work';

const STEP: StepView = {
  id: 's1',
  kind: 'bash',
  verb: '跑命令',
  title: 'npm test',
  status: 'failed',
  approval: '',
  approvalId: '',
  command: 'npm test',
  paths: [],
  output: '',
  at: 0,
  updatedAt: 0,
  durationMs: 0,
};

describe('执行卡里没成那一步交给管家的摘要', () => {
  it('带命令和输出最后几行，令牌先打码', () => {
    const fakeKey = ['sk', 'abcdefghijklmnopqrst'].join('-');
    const output = [
      '第一行',
      ...Array.from({ length: 30 }, (_, i) => `行 ${i}`),
      `key ${fakeKey}`,
    ].join('\n');
    const text = failedStepSummary({ ...STEP, output });
    expect(text).toContain('成员这一步没成：跑命令 npm test');
    expect(text).toContain('命令：npm test');
    expect(text).not.toContain('第一行');
    expect(text).not.toContain(fakeKey);
  });

  it('没有输出时不写输出那一段', () => {
    expect(failedStepSummary(STEP)).not.toContain('输出最后几行');
  });
});

import { describe, expect, it, vi } from 'vitest';
import { createHealthCheckRunner, parseMemberHealthReport } from './member-health';

const REPORT = {
  checkedAt: 1,
  rows: [
    {
      id: 'claude',
      label: 'Claude Code',
      status: '有问题',
      line: '没装',
      fix: '按官方说明安装',
      checks: [
        {
          name: 'installed',
          status: '有问题',
          detail: '没找到',
          fix: '按官方说明安装',
          executablePath: null,
          version: null,
        },
      ],
    },
  ],
};

describe('体检启动去重', () => {
  it('首启与补跑共用同一次在跑体检，跑完才允许下一次', async () => {
    const run = vi.fn(() => Promise.resolve(1));
    const runner = createHealthCheckRunner(run);
    const first = runner();
    const second = runner();
    expect(run).toHaveBeenCalledTimes(1);
    await Promise.all([first, second]);
    await runner();
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('体检报告缓存', () => {
  it('保留成员结论和安装检查', () => {
    expect(parseMemberHealthReport(REPORT)).toEqual(REPORT);
  });

  it('坏报告不替成员猜结论', () => {
    expect(parseMemberHealthReport(null)).toBeNull();
    expect(parseMemberHealthReport({ checkedAt: '今天', rows: [] })).toBeNull();
    expect(parseMemberHealthReport({ checkedAt: 1, rows: [{ id: 'claude' }] })).toEqual({
      checkedAt: 1,
      rows: [],
    });
  });
});

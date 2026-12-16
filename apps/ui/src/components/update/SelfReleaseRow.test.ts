import { describe, expect, it, vi } from 'vitest';

// 裸跑 vitest（不带 config/vitest.config.ts）时 @host 别名不解析，这里虚接一下；
// 时刻写法用真的 whenText，和全软件同一种。
vi.mock('@host', async () => ({
  messageOf: (error: unknown) => String(error),
  whenText: (await import('../../host/kit/format')).whenText,
}));
import type { SelfReleaseView } from '@feng/contracts';
import { selfReleaseText } from './SelfReleaseRow';

const now = new Date(2026, 10, 30, 16, 30).getTime();
const at = (hour: number, minute: number, day = 30): number =>
  new Date(2026, 10, day, hour, minute).getTime();
const base: SelfReleaseView = {
  status: 'running',
  startedAt: at(15, 20),
  finishedAt: null,
  version: '',
  failedStep: '',
  logFile: 'D:/数据/日志/出新版.txt',
  queued: false,
  taskIds: ['T1'],
};

describe('「关于与更新」里出新版那一句', () => {
  it('在做：说几点开始、大概多久、做好后去哪看', () => {
    expect(selfReleaseText(base, now)).toBe(
      '风改进了自己，正在做新版（今天 15:20 开始，一般要十几分钟，这期间照常用），做好后这里会提示换上',
    );
  });

  it('又有新改动：说清这版做完会再做一版把它们带上', () => {
    expect(selfReleaseText({ ...base, queued: true }, now)).toBe(
      '风改进了自己，正在做新版（今天 15:20 开始，一般要十几分钟，这期间照常用）；刚才又有新改动，这版做完会再做一版把它们带上',
    );
  });

  it('做好了、有更新来源：说版本号、完成时刻，正在查更新', () => {
    expect(
      selfReleaseText({ ...base, status: 'done', version: '0.1.2', finishedAt: at(16, 25) }, now),
    ).toBe('风做好了新版 0.1.2（今天 16:25），正在查更新…');
  });

  it('做好了、这一份没法一键更新：说清换不上', () => {
    expect(
      selfReleaseText(
        { ...base, status: 'done', version: '0.1.2', finishedAt: at(16, 25) },
        now,
        false,
      ),
    ).toBe('风做好了新版 0.1.2，但这一份风没法一键更新，换不上');
  });

  it('没做成、有日志：说卡在哪、安抚一句、叫去看日志或再做一次', () => {
    expect(
      selfReleaseText(
        { ...base, status: 'failed', failedStep: '端到端测试没过', finishedAt: at(9, 5, 29) },
        now,
      ),
    ).toBe(
      '风改进了自己，但这次没能做成新版（昨天 09:05）：端到端测试没过。不影响现在使用，点「看日志」看原因，或点「再做一次」',
    );
  });

  it('没做成、没日志：只叫再做一次，不叫去看日志', () => {
    expect(
      selfReleaseText(
        {
          ...base,
          status: 'failed',
          failedStep: '类型检查没过',
          finishedAt: at(9, 5, 29),
          logFile: '',
        },
        now,
      ),
    ).toBe(
      '风改进了自己，但这次没能做成新版（昨天 09:05）：类型检查没过。不影响现在使用，点「再做一次」重做',
    );
  });

  it('没做成、原因末尾带句号：只出一个句号', () => {
    const text = selfReleaseText(
      { ...base, status: 'failed', failedStep: '类型检查没过。', finishedAt: at(9, 5, 29) },
      now,
    );
    expect(text).toBe(
      '风改进了自己，但这次没能做成新版（昨天 09:05）：类型检查没过。不影响现在使用，点「看日志」看原因，或点「再做一次」',
    );
    expect(text).not.toContain('。。');
  });

  it('没做成、原因为空：不出冒号', () => {
    const text = selfReleaseText(
      { ...base, status: 'failed', failedStep: '', finishedAt: at(9, 5, 29), logFile: '' },
      now,
    );
    expect(text).toBe(
      '风改进了自己，但这次没能做成新版（昨天 09:05）。不影响现在使用，点「再做一次」重做',
    );
    expect(text).not.toContain('：');
  });
});

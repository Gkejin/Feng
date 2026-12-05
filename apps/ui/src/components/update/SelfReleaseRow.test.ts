import { describe, expect, it } from 'vitest';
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
  it('在出：几点开始、大概多久；又并进来新改动的说出完再出一次', () => {
    expect(selfReleaseText(base, now)).toBe(
      '正在出新版：先把各项检查跑一遍再打包，15:20 开始，一般要十几分钟',
    );
    expect(selfReleaseText({ ...base, queued: true }, now)).toMatch(
      /；出完还会再出一次，把刚才新加的改动也带上$/u,
    );
  });

  it('出好了说版本号和下一步；没能出新版说卡在哪一步；不是今天的带上日期', () => {
    expect(
      selfReleaseText({ ...base, status: 'done', version: '0.1.2', finishedAt: at(16, 25) }, now),
    ).toBe('新版 0.1.2 出好了（16:25），更新程序准备好后点「重启完成更新」换上');
    expect(
      selfReleaseText(
        { ...base, status: 'failed', failedStep: '端到端测试没过', finishedAt: at(9, 5, 29) },
        now,
      ),
    ).toBe('没能出新版：端到端测试没过（11月29日 09:05）。点「看日志」看原因，或点「再出一次」');
  });
});

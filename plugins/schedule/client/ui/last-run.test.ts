import { describe, expect, it } from 'vitest';
import { nextRunLabel } from './cron-text';
import { lastRunTaskId, lastRunText, resultTaskOf } from './last-run';

// 定时任务列表每条在「下一次」旁边写上次跑：看得出到点跑没跑过，不用自己翻任务中心。
describe('定时任务上次跑', () => {
  const now = new Date(2026, 11, 9, 10, 0).getTime();
  const iso = (month: number, day: number, hour: number, minute: number): string =>
    new Date(2026, month, day, hour, minute).toISOString();

  it('没跑过写「还没跑过」，记下的时刻读不出来也一样', () => {
    expect(lastRunText(null, now)).toBe('还没跑过');
    expect(lastRunText('不是时刻', now)).toBe('还没跑过');
  });

  it('今天、昨天直接说，钟点都是两位', () => {
    expect(lastRunText(iso(11, 9, 8, 0), now)).toBe('上次跑 今天 08:00');
    expect(lastRunText(iso(11, 8, 18, 5), now)).toBe('上次跑 昨天 18:05');
  });

  it('更早的写日期和星期，跟「下一次」同一套写法', () => {
    for (const at of [new Date(2026, 11, 7, 9, 0), new Date(2026, 10, 30, 9, 0)]) {
      expect(lastRunText(at.toISOString(), now)).toBe(`上次跑 ${nextRunLabel(at.getTime(), now)}`);
    }
    expect(lastRunText(iso(11, 7, 9, 0), now)).toContain('周一 09:00');
  });
});

// 「看这次结果」：上次跑派出去的那件按编号找，任务中心里还有才出按钮。
describe('上次跑对应的任务', () => {
  const at = new Date(2026, 11, 9, 9, 0);

  it('编号照派活时的起名：sched-条目编号-计划时刻毫秒', () => {
    expect(lastRunTaskId('e1', at.toISOString())).toBe(`sched-e1-${String(at.getTime())}`);
  });

  it('没跑过、时刻读不出来、条目没编号时回空串', () => {
    expect(lastRunTaskId('e1', null)).toBe('');
    expect(lastRunTaskId('e1', '不是时刻')).toBe('');
    expect(lastRunTaskId('', at.toISOString())).toBe('');
  });

  it('按钮有编号才出现：任务中心里还有这件才给编号', () => {
    const id = lastRunTaskId('e1', at.toISOString());
    expect(resultTaskOf('e1', at.toISOString(), new Set([id]))).toBe(id);
    expect(resultTaskOf('e1', at.toISOString(), new Set())).toBe('');
    expect(resultTaskOf('e1', null, new Set([id]))).toBe('');
  });
});

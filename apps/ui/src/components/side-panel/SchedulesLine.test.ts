import { describe, expect, it } from 'vitest';
import type { ScheduleView } from '@feng/contracts';
import { nextSchedule, scheduleLineText } from './SchedulesLine';

// 调度表里的条目：只写这一行用得上的几列，其余按存档的默认值补齐。
function schedule(
  id: string,
  nextRun: string | null,
  overrides: Partial<ScheduleView> = {},
): ScheduleView {
  return {
    id,
    cron: '0 9 * * *',
    timezone: 'Asia/Shanghai',
    text: `任务 ${id}`,
    memberId: 'fake-member',
    sessionMode: 'new',
    sessionId: null,
    worktree: null,
    catchUp: 'skip',
    paused: false,
    createdAt: '2026-12-02T00:00:00.000Z',
    lastRun: null,
    resumedAt: null,
    anchorAt: null,
    nextRun,
    ...overrides,
  };
}

describe('右栏末尾的定时一行', () => {
  it('全暂停就不占位置', () => {
    expect(
      nextSchedule([
        schedule('a', '2026-12-03T01:00:00.000Z', { paused: true }),
        schedule('b', '2026-12-04T01:00:00.000Z', { paused: true }),
      ]),
    ).toBeNull();
  });

  it('算不出下一次的跳过，全都算不出也是不占位置', () => {
    expect(nextSchedule([schedule('a', null), schedule('b', '不是时间')])).toBeNull();
    expect(
      nextSchedule([
        schedule('a', null),
        schedule('b', '不是时间'),
        schedule('c', '2026-12-03T01:00:00.000Z'),
      ]),
    ).toEqual({ active: 3, text: '任务 c', at: Date.parse('2026-12-03T01:00:00.000Z') });
  });

  it('取最先到点的那条，暂停的再早也不算', () => {
    const next = nextSchedule([
      schedule('a', '2026-12-05T01:00:00.000Z'),
      schedule('b', '2026-12-03T01:00:00.000Z'),
      schedule('c', '2026-12-02T01:00:00.000Z', { paused: true }),
    ]);
    expect(next).toEqual({ active: 2, text: '任务 b', at: Date.parse('2026-12-03T01:00:00.000Z') });
  });

  it('active 只数没暂停的，跟算不算得出下一次无关', () => {
    expect(
      nextSchedule([
        schedule('a', '2026-12-03T01:00:00.000Z'),
        schedule('b', null),
        schedule('c', '不是时间'),
        schedule('d', '2026-12-04T01:00:00.000Z', { paused: true }),
      ]),
    ).toMatchObject({ active: 3, text: '任务 a' });
  });
});

describe('下次定时那行：时刻已经过去时写明错过了', () => {
  const at = new Date(2026, 11, 7, 8, 0).getTime();

  it('还没到点照常写时刻', () => {
    const now = new Date(2026, 11, 7, 7, 0).getTime();
    expect(scheduleLineText({ active: 1, text: '整理日报', at }, now)).toBe(
      '下次定时：今天 08:00 整理日报',
    );
  });

  it('已经过了点写「错过了，等补跑」', () => {
    const now = new Date(2026, 11, 7, 10, 0).getTime();
    expect(scheduleLineText({ active: 1, text: '整理日报', at }, now)).toBe(
      '下次定时：今天 08:00（错过了，等补跑） 整理日报',
    );
  });
});

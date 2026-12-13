import { describe, expect, it } from 'vitest';
import type { ScheduleView } from '@feng/contracts';
import { ALL_PAUSED_TEXT, nextSchedule, scheduleLine, scheduleLineText } from './SchedulesLine';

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

describe('右栏那一行写什么：全暂停了留一行入口', () => {
  const now = new Date(2026, 11, 7, 7, 0).getTime();
  const at = new Date(2026, 11, 7, 8, 0).toISOString();

  it('有条目但全暂停了：写「定时任务都暂停了」，不写条数，点开照旧管理', () => {
    expect(
      scheduleLine(
        [schedule('a', at, { paused: true }), schedule('b', null, { paused: true })],
        now,
      ),
    ).toEqual({
      text: ALL_PAUSED_TEXT,
      title: '定时任务都暂停了（点开管理定时任务）',
      active: 0,
    });
    expect(ALL_PAUSED_TEXT).toBe('定时任务都暂停了');
  });

  it('一条都没有就不占位置', () => {
    expect(scheduleLine([], now)).toBeNull();
  });

  it('有在跑的但都算不出下一次：不算全暂停，照旧不占位置', () => {
    expect(
      scheduleLine([schedule('a', null), schedule('b', '不是时间', { paused: true })], now),
    ).toBeNull();
  });

  it('有算得出下一次的：写最先到点那条，悬停写它做什么，条数只数没暂停的', () => {
    expect(
      scheduleLine(
        [
          schedule('a', at, { text: '整理日报' }),
          schedule('b', null),
          schedule('c', at, { paused: true }),
        ],
        now,
      ),
    ).toEqual({
      text: '下次定时：今天 08:00 整理日报',
      title: '整理日报（点开管理定时任务）',
      active: 2,
    });
  });
});

import { describe, expect, it } from 'vitest';
import { activityState, applyActivityEvent } from '../../apps/ui/src/host/kit/activity-store';

/** 群状态带来的额度窗口：外壳从额度窗口文件读出来，当前账号摘要另带一份。 */
const VIEW = {
  claude: {
    'acct-old': {
      display: null,
      suspectSwitched: true,
      five_hour: {
        resetAt: 1000,
        source: 'auto_error',
        observedAt: 100,
        remainingPercent: 12.5,
        exhausted: true,
      },
    },
    'acct-now': {
      display: 'ab***@example.com',
      suspectSwitched: false,
      weekly: {
        resetAt: 9000,
        source: 'auto_status',
        observedAt: 200,
        remainingPercent: null,
        exhausted: false,
      },
    },
  },
};

function pushQuota(manual?: {
  memberId: string;
  account: string;
  window: 'five_hour' | 'weekly';
  resetAt: number;
  now: number;
}): void {
  applyActivityEvent('groups/state', {
    state: {
      quota: {
        view: VIEW,
        current: { claude: 'acct-now' },
        ...(manual === undefined ? {} : { manual }),
      },
    },
  });
}

describe('按账号的额度行送到界面', () => {
  it('摊平成行，当前账号排第一并标 current，其他字段原样带出', () => {
    pushQuota();
    const rows = activityState().quotaRows;
    expect(rows.map((row) => row.account)).toEqual(['acct-now', 'acct-old']);
    expect(rows.map((row) => row.current)).toEqual([true, false]);
    expect(rows[0]).toEqual({
      memberId: 'claude',
      account: 'acct-now',
      display: 'ab***@example.com',
      current: true,
      suspectSwitched: false,
      weekly: {
        resetAt: 9000,
        source: 'auto_status',
        observedAt: 200,
        remainingPercent: null,
        exhausted: false,
      },
    });
    expect(rows[1]?.suspectSwitched).toBe(true);
    expect(rows[1]?.five_hour).toEqual({
      resetAt: 1000,
      source: 'auto_error',
      observedAt: 100,
      remainingPercent: 12.5,
      exhausted: true,
    });
  });

  it('手填一档写成 manual，记下填写时刻，不动其他档', () => {
    pushQuota();
    pushQuota({
      memberId: 'claude',
      account: 'acct-old',
      window: 'weekly',
      resetAt: 4321,
      now: 300,
    });
    const rows = activityState().quotaRows;
    expect(rows.map((row) => row.account)).toEqual(['acct-now', 'acct-old']);
    expect(rows[1]?.weekly).toEqual({
      resetAt: 4321,
      source: 'manual',
      observedAt: 300,
      remainingPercent: null,
      exhausted: false,
    });
    expect(rows[1]?.five_hour).toEqual({
      resetAt: 1000,
      source: 'auto_error',
      observedAt: 100,
      remainingPercent: 12.5,
      exhausted: true,
    });
  });
});

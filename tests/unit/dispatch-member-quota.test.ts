import { describe, expect, it } from 'vitest';
import { freeSlotsOf, planDuty } from '../../plugins/dispatch/center-wiring.mjs';
import { clockText, restBlockedMessage, restMessage } from '../../plugins/dispatch/concurrency.mjs';

const at = (day: number, hour: number, minute: number): number =>
  new Date(2026, 10, day, hour, minute).getTime();

describe('派活照成员名额挡活的小判断', () => {
  it('任务中心挑成员：设置里的在岗打底，这件失败过的再标不在岗', () => {
    expect(planDuty({ feng: true, marvis: false }, { feng: false })).toEqual({
      feng: false,
      marvis: false,
    });
    expect(planDuty(undefined, { claude: false })).toEqual({ claude: false });
    expect(planDuty({ feng: true }, undefined)).toEqual({ feng: true });
  });

  it('空位：在休息的一个都不给，否则上限减在跑的', () => {
    const deps = {
      limitOf: () => 3,
      runningCountsByMember: () => ({ feng: 1 }),
      resting: (memberId: string) => memberId === 'marvis',
    };
    expect(freeSlotsOf('feng', deps)).toBe(2);
    expect(freeSlotsOf('marvis', deps)).toBe(0);
    expect(
      freeSlotsOf('feng', {
        limitOf: deps.limitOf,
        runningCountsByMember: deps.runningCountsByMember,
      }),
    ).toBe(2);
  });

  it('休到几点：同一天只写时分，跨天前面加月日', () => {
    expect(clockText(at(30, 9, 5), at(30, 8, 0))).toBe('09:05');
    expect(clockText(new Date(2026, 11, 1, 0, 30).getTime(), at(30, 23, 50))).toBe('12-01 00:30');
    expect(restMessage('风', at(30, 13, 0), at(30, 12, 10))).toBe(
      '风在休息，到 13:00 自动接着派；要改休息时段到设置里改。',
    );
    expect(restBlockedMessage('Marvis', at(30, 13, 0), at(30, 12, 10))).toBe(
      'Marvis在休息，到 13:00 自动接着派，或者改休息时段',
    );
  });
});

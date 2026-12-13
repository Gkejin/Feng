import { describe, expect, it } from 'vitest';
import {
  parseWatchAlert,
  tailLines,
  WATCH_RETRY_HINT,
  watchAlertHeadline,
  watchAlertShown,
  type WatchAlert,
} from './watch-alert';

const MINUTE = 60_000;
const NOW = 1000 * MINUTE;

function alertOf(extra: Partial<WatchAlert> = {}): WatchAlert {
  return {
    kind: 'no_real_activity',
    reason: 'real_activity_quiet',
    since: NOW - 7 * MINUTE,
    notifiedAt: NOW,
    snoozeUntil: NOW + 5 * MINUTE,
    elapsedMs: 0,
    command: '',
    tailOutput: '',
    ...extra,
  };
}

describe('看门狗预警', () => {
  it('从领取记录认出预警，命令行数组拼成一行；没有或形状不对回 null', () => {
    expect(parseWatchAlert({ memberId: 'm1' })).toBeNull();
    expect(parseWatchAlert({ watchAlert: '坏了' })).toBeNull();
    expect(parseWatchAlert(null)).toBeNull();
    expect(
      parseWatchAlert({
        watchAlert: {
          kind: 'command_silent',
          since: 5,
          notifiedAt: 6,
          snoozeUntil: 7,
          elapsedMs: 180_000,
          command: ['npx', 'vitest', 'run'],
          tailOutput: 'ok',
        },
      }),
    ).toEqual({
      kind: 'command_silent',
      reason: '',
      since: 5,
      notifiedAt: 6,
      snoozeUntil: 7,
      elapsedMs: 180_000,
      command: 'npx vitest run',
      tailOutput: 'ok',
    });
  });

  it('新报的露出来；本人点了继续等（后台顺延 10 分钟）就收起', () => {
    expect(watchAlertShown(null)).toBe(false);
    expect(watchAlertShown(alertOf())).toBe(true);
    expect(watchAlertShown(alertOf({ snoozeUntil: NOW + 10 * MINUTE }))).toBe(false);
    expect(watchAlertShown(alertOf({ notifiedAt: 0, snoozeUntil: 0 }))).toBe(true);
  });

  it('第一句按种类说现象：有命令说命令没输出，量好的时长优先', () => {
    expect(
      watchAlertHeadline(alertOf({ command: 'npx vitest run', elapsedMs: 3 * MINUTE }), NOW),
    ).toBe('命令 3 分钟没有新输出');
    expect(watchAlertHeadline(alertOf(), NOW)).toBe('7 分钟没动静');
    expect(watchAlertHeadline(alertOf({ kind: 'doing_timeout', reason: '跑端到端' }), NOW)).toBe(
      '「跑端到端」7 分钟没进展',
    );
    expect(watchAlertHeadline(alertOf({ kind: 'hung', since: NOW - 20_000 }), NOW)).toBe(
      '1 分钟联系不上',
    );
    expect(watchAlertHeadline(alertOf({ kind: 'max_claim', since: NOW - 150 * MINUTE }), NOW)).toBe(
      '这一段做了 2 小时 30 分钟还没交',
    );
  });

  it('最后几行输出只留末尾 6 行', () => {
    const output = ['1', '2', '3', '4', '5', '6', '7', '8', ''].join('\n');
    expect(tailLines(output)).toBe(['3', '4', '5', '6', '7', '8'].join('\n'));
  });

  it('「只重问这一次」那句写清什么时候点、点了不停会话', () => {
    expect(WATCH_RETRY_HINT).toContain('模型那边半天没动静、像是断了');
    expect(WATCH_RETRY_HINT).toContain('不停会话');
    expect(WATCH_RETRY_HINT).toContain('已读的内容都留着');
  });
});

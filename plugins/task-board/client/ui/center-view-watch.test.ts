import { describe, expect, it } from 'vitest';
import { runningMeta } from './center-view';
import { parseCenterTaskList } from './session';

const MINUTE = 60_000;
const NOW = 1000 * MINUTE;

/** 照后台广播的样子搭一件在做的，经真的解析走一遍。 */
function runningTask(watchAlert: Record<string, unknown> | undefined) {
  const [task] = parseCenterTaskList([
    {
      id: 't1',
      title: '把首页按钮文字统一',
      status: 'claimed',
      claim: {
        memberId: 'fake-member',
        claimedAt: NOW - 20 * MINUTE,
        doing: '跑单测',
        doingSince: NOW - 4 * MINUTE,
        ...(watchAlert === undefined ? {} : { watchAlert }),
      },
    },
  ]);
  if (task === undefined) throw new Error('没解析出来');
  return task;
}

describe('进行中那一行遇上看门狗预警', () => {
  const fresh = {
    kind: 'command_silent',
    since: NOW - 3 * MINUTE,
    notifiedAt: NOW - MINUTE,
    snoozeUntil: NOW + 4 * MINUTE,
    command: 'npx vitest run',
  };

  it('新报的预警整行换成多久没动静，用警示色', () => {
    expect(runningTask(fresh).watchAlert?.command).toBe('npx vitest run');
    expect(runningMeta(runningTask(fresh), NOW)).toEqual({ text: '3 分钟没动静', warn: true });
  });

  it('本人说过继续等（顺延 10 分钟）或者没有预警，照常写做了多久和进展', () => {
    const waited = { ...fresh, notifiedAt: NOW, snoozeUntil: NOW + 10 * MINUTE };
    const normal = { text: '做了 20 分钟 · 跑单测', warn: false };
    expect(runningMeta(runningTask(waited), NOW)).toEqual(normal);
    expect(runningMeta(runningTask(undefined), NOW)).toEqual(normal);
    expect(runningTask(undefined).watchAlert).toBeNull();
  });
});

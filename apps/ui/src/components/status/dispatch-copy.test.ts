import { describe, expect, it } from 'vitest';
import { DISPATCH_NOTICE_KINDS } from '@feng/contracts';
import { dispatchFailureLabel, dispatchNoticeTone, shownFailure } from './dispatch-copy';

describe('暂停只读失败文案', () => {
  it('按操作出规格句式，不把原因写死在组件里', () => {
    expect(dispatchFailureLabel('pause')).toBe('没能全部暂停');
    expect(dispatchFailureLabel('resume')).toBe('没能全部继续');
    expect(dispatchFailureLabel('setReadOnly', true)).toBe('没能禁止改文件');
    expect(dispatchFailureLabel('setReadOnly', false)).toBe('没能允许改文件');
  });
});

describe('派活通知上不上提示条', () => {
  it('要留意的用提醒色，已在别处显示的不重复上条', () => {
    expect(dispatchNoticeTone('quota_blocked')).toBe('warning');
    expect(dispatchNoticeTone('checkpoint_failed')).toBe('warning');
    expect(dispatchNoticeTone('member_failed')).toBe('warning');
    expect(dispatchNoticeTone('resumed')).toBe('neutral');
    expect(dispatchNoticeTone('paused')).toBeNull();
    expect(dispatchNoticeTone('concurrency')).toBeNull();
  });

  it('看门狗预警和会话退出后找不到交回用提醒色，上级下的停会话指令只告诉一声', () => {
    expect(dispatchNoticeTone('watch_alert')).toBe('warning');
    expect(dispatchNoticeTone('dispatch_exit_lost')).toBe('warning');
    expect(dispatchNoticeTone('watch_decision_stop')).toBe('neutral');
  });

  it('契约里的每一种通知都有去处', () => {
    for (const kind of DISPATCH_NOTICE_KINDS) {
      expect(['warning', 'neutral', null]).toContain(dispatchNoticeTone(kind));
    }
  });
});

describe('暂停派活失败提示能关上', () => {
  it('关上的那一条不再显示，下一次失败照常出', () => {
    const first = { text: '没能全部暂停：超时' };
    const second = { text: '没能全部暂停：超时' };
    expect(shownFailure(first, null)).toBe(first);
    expect(shownFailure(first, first)).toBeNull();
    expect(shownFailure(second, first)).toBe(second);
    expect(shownFailure(null, first)).toBeNull();
  });
});

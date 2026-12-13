// 提示条那一摞盖住中栏时间线底部时，时间线底部要留多少空（t2023）。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  NOTICE_SPACE_VAR,
  noticeStackSpace,
} from '../../apps/ui/src/components/status/NoticeStack';

const flow = { left: 300, top: 100, width: 900, height: 560 };

describe('noticeStackSpace', () => {
  it('有提示条时留出提示条上沿往上 8 到时间线底边这一段', () => {
    // 时间线底边 660，提示条上沿 590：盖住 70，再加 8 的间距
    expect(noticeStackSpace({ left: 400, top: 590, width: 600, height: 64 }, flow)).toBe(78);
  });

  it('两行的提示条更高，留空跟着变大', () => {
    expect(noticeStackSpace({ left: 400, top: 560, width: 600, height: 94 }, flow)).toBe(108);
  });

  it('没有提示条、或量不到时间线时是 0', () => {
    expect(noticeStackSpace(null, flow)).toBe(0);
    expect(noticeStackSpace({ left: 0, top: 590, width: 10, height: 10 }, null)).toBe(0);
  });

  it('提示条整个在时间线下面、没盖住时是 0', () => {
    expect(noticeStackSpace({ left: 400, top: 700, width: 600, height: 40 }, flow)).toBe(0);
  });

  it('时间线底部留白和滚到某条时的停靠都用这个变量', () => {
    const css = readFileSync(
      new URL('../../apps/ui/src/components/inbox/activity.css', import.meta.url),
      'utf8',
    );
    expect(css).toContain(`padding-bottom: var(${NOTICE_SPACE_VAR})`);
    expect(css).toContain(`scroll-padding-bottom: var(${NOTICE_SPACE_VAR})`);
  });
});

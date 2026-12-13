import { describe, expect, it } from 'vitest';
import type { ScheduleView } from '@feng/contracts';
import {
  catchUpOutcomeFromNotice,
  catchUpOutcomeFromState,
  catchUpSwitchLabel,
  catchUpText,
  otherCatchUp,
  startCatchUp,
} from './catch-up-switch';

function entry(catchUp: 'latest' | 'skip'): ScheduleView {
  return { id: 'sch-1', catchUp } as unknown as ScheduleView;
}

describe('错过补跑档位', () => {
  it('列表说法和新建表单两档叫法一致', () => {
    expect(catchUpText('latest')).toBe('错过了醒来补做最近一次');
    expect(catchUpText('skip')).toBe('错过了不补，等下一次');
  });

  it('点一下切到另一档，按钮写切过去以后的样子', () => {
    expect(otherCatchUp('latest')).toBe('skip');
    expect(otherCatchUp('skip')).toBe('latest');
    expect(catchUpSwitchLabel('latest')).toBe('改成不补');
    expect(catchUpSwitchLabel('skip')).toBe('改成补做');
    expect(startCatchUp('sch-1', 'latest')).toMatchObject({
      op: 'schedule-set-catchup',
      id: 'sch-1',
      target: 'skip',
      key: 'catchup:sch-1',
    });
  });

  it('清单里换到目标档才算成，没换接着等，条目没了算没成', () => {
    const command = startCatchUp('sch-1', 'latest');
    expect(catchUpOutcomeFromState(command, [entry('skip')])).toEqual({ ok: true });
    expect(catchUpOutcomeFromState(command, [entry('latest')])).toBeNull();
    expect(catchUpOutcomeFromState(command, [])).toEqual({
      ok: false,
      text: '没能改错过补跑的设置：这一条已经不在了。再试一次',
    });
  });

  it('等结果时来了定时任务报错就是没成，别的提示不算', () => {
    const command = startCatchUp('sch-1', 'skip');
    expect(
      catchUpOutcomeFromNotice(command, { kind: 'schedule_error', message: '存档写不进去。' }),
    ).toEqual({ ok: false, text: '没能改错过补跑的设置：存档写不进去。再试一次' });
    expect(catchUpOutcomeFromNotice(command, { kind: 'dispatch_paused', message: 'x' })).toBeNull();
  });
});

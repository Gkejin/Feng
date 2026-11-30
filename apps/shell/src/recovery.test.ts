import { describe, expect, it } from 'vitest';
import { createStartModeTracker } from './recovery';

describe('启动档降档账本', () => {
  it('连败到阈值降一档，并记下来源档位与本次失败数', () => {
    const tracker = createStartModeTracker({ failuresPerStep: 2 });

    expect(tracker.recordFailureBeforeHandshake()).toEqual({
      from: 'normal',
      mode: 'normal',
      downgraded: false,
      stopped: false,
      failures: 1,
      startupFailure: null,
    });
    expect(tracker.recordFailureBeforeHandshake()).toEqual({
      from: 'normal',
      mode: 'last-good',
      downgraded: true,
      stopped: false,
      failures: 2,
      startupFailure: null,
    });
    expect(tracker.getMode()).toBe('last-good');
    expect(tracker.lastFailureCount()).toBe(0);
  });

  it('握手成功清零连败次数', () => {
    const tracker = createStartModeTracker({ failuresPerStep: 3 });
    tracker.recordFailureBeforeHandshake();
    expect(tracker.lastFailureCount()).toBe(1);

    tracker.recordHandshake();
    expect(tracker.lastFailureCount()).toBe(0);
  });

  it('降到安全档后再连败就停下，不会无限降档', () => {
    const tracker = createStartModeTracker({ initial: 'safe', failuresPerStep: 2 });

    expect(tracker.recordFailureBeforeHandshake().downgraded).toBe(false);
    const last = tracker.recordFailureBeforeHandshake();
    expect(last).toEqual({
      from: 'safe',
      mode: 'safe',
      downgraded: false,
      stopped: true,
      failures: 2,
      startupFailure: null,
    });
    expect(tracker.isStopped()).toBe(true);
  });

  it('resetTo 只重置账本，回到正常档后可以重新降档', () => {
    const tracker = createStartModeTracker({ initial: 'safe', failuresPerStep: 2 });
    tracker.recordFailureBeforeHandshake();
    tracker.recordFailureBeforeHandshake();

    tracker.resetTo('normal');
    expect(tracker.getMode()).toBe('normal');
    expect(tracker.isStopped()).toBe(false);
    expect(tracker.lastFailureCount()).toBe(0);
    expect(tracker.recordFailureBeforeHandshake().from).toBe('normal');
  });

  it('resetTo 到安全档后仍会连败停下', () => {
    const tracker = createStartModeTracker({ failuresPerStep: 2 });
    tracker.resetTo('safe');

    tracker.recordFailureBeforeHandshake();
    expect(tracker.recordFailureBeforeHandshake().stopped).toBe(true);
  });

  it('失败账本带上阶段文件里的报错与位置', () => {
    const tracker = createStartModeTracker({ failuresPerStep: 2 });
    const failure = {
      stage: '读设置' as const,
      message: '设置库打不开',
      file: 'packages/store/src/index.ts',
      line: 18,
    };

    expect(tracker.recordFailureBeforeHandshake(failure).startupFailure).toEqual(failure);
  });
});

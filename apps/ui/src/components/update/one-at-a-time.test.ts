import { describe, expect, it } from 'vitest';
import { oneAtATime } from './one-at-a-time';

describe('更新按钮防连点', () => {
  it('上一次还没回话时再点不再发；回话了（成或不成）才能再发', async () => {
    let calls = 0;
    let finish: () => void = () => undefined;
    let fail: (error: Error) => void = () => undefined;
    const gate = oneAtATime();
    const guarded = () =>
      gate(
        () =>
          new Promise<string>((resolve, reject) => {
            calls += 1;
            finish = () => resolve('好了');
            fail = reject;
          }),
      );
    const first = guarded();
    expect(guarded()).toBeNull();
    expect(calls).toBe(1);
    finish();
    await expect(first).resolves.toBe('好了');
    const second = guarded();
    expect(calls).toBe(2);
    fail(new Error('断网了'));
    await expect(second).rejects.toThrow('断网了');
    // 换一件事（比如检查更新换成装这个）也走同一道闸。
    expect(gate(() => Promise.resolve(1))).not.toBeNull();
    expect(calls).toBe(2);
  });
});

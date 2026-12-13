import { describe, expect, it } from 'vitest';
import { restoreGate } from './restore-gate';

describe('「回到这句之前」防连点', () => {
  it('上一次还原还没回话时再点不再发：还原会收起对话、退回文件，发两遍就退两次', async () => {
    let calls = 0;
    let finish: () => void = () => undefined;
    const gate = restoreGate();
    const run = () =>
      gate(
        () =>
          new Promise<void>((resolve) => {
            calls += 1;
            finish = resolve;
          }),
      );
    const first = run();
    expect(run()).toBeNull();
    expect(calls).toBe(1);
    finish();
    await first;
    expect(run()).not.toBeNull();
    expect(calls).toBe(2);
  });

  it('上一次没成（抛错）也放开，能再点一次', async () => {
    const gate = restoreGate();
    await expect(gate(() => Promise.reject(new Error('断开了')))).rejects.toThrow('断开了');
    expect(gate(() => Promise.resolve())).not.toBeNull();
  });
});

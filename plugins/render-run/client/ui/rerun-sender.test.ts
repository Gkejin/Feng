import { describe, expect, it } from 'vitest';
import { rerunSender } from './rerun-sender';

describe('执行条两种重跑防连点', () => {
  it('上一次重跑还没回话时，再点「按改过的这一步重跑」或「整轮重跑」都不发', async () => {
    const sent: Record<string, unknown>[] = [];
    let finish: () => void = () => undefined;
    const sender = rerunSender(
      (payload) =>
        new Promise<void>((resolve) => {
          sent.push(payload);
          finish = resolve;
        }),
    );
    const first = sender.rerun('s-1', 'step-2', { text: 'npm test' });
    expect(sender.rerun('s-1', 'step-2', { text: 'npm test' })).toBeNull();
    expect(sender.rerunAll('s-1')).toBeNull();
    expect(sent).toEqual([
      { op: 'rerun', sessionId: 's-1', stepId: 'step-2', patch: { text: 'npm test' } },
    ]);
    finish();
    await first;
    const again = sender.rerunAll('s-1');
    expect(again).not.toBeNull();
    expect(sent[1]).toEqual({ op: 'rerunAll', sessionId: 's-1' });
    finish();
    await again;
  });

  it('上一次没成也放开，能点「重试」', async () => {
    const sender = rerunSender(() => Promise.reject(new Error('断开了')));
    await expect(sender.rerunAll('s-1')).rejects.toThrow('断开了');
    const again = sender.rerunAll('s-1');
    expect(again).not.toBeNull();
    await expect(again).rejects.toThrow('断开了');
  });
});

import { describe, expect, it, vi } from 'vitest';
import { submitDecision } from './decision-command';

describe('U16a 决策提交 op 不可覆盖', () => {
  it('参数里夹别的 op，发出去的仍是 resolveDecision 且只带两个字段', async () => {
    const send = vi.fn<(op: string, payload: Record<string, unknown>) => Promise<void>>();
    send.mockResolvedValue(undefined);
    const payload = {
      decisionId: 'd-1',
      optionId: 'short',
      op: 'setReadOnly',
      groupMessage: '越权命令',
    };
    await submitDecision(payload, send);
    expect(send).toHaveBeenCalledWith('resolveDecision', {
      decisionId: 'd-1',
      optionId: 'short',
    });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { dispatchCommand, HostCommandUnavailableError } from './dispatch';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('宿主中性派活通道', () => {
  it('payload 里的 op 盖不掉单独传入的 op', async () => {
    const command = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', {
      fengApp: { dispatchCommand: command },
    });
    await dispatchCommand('resolveDecision', {
      decisionId: 'd-1',
      optionId: 'short',
      op: 'setReadOnly',
    });
    expect(command).toHaveBeenCalledWith({
      decisionId: 'd-1',
      optionId: 'short',
      op: 'resolveDecision',
    });
  });

  it('没有宿主命令通道时抛中性错误', async () => {
    vi.stubGlobal('window', {});
    await expect(dispatchCommand('state', {})).rejects.toBeInstanceOf(HostCommandUnavailableError);
  });
});

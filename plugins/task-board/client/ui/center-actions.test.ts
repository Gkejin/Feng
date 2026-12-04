/**
 * 右栏的「停下」：走派活命令 stopTask，发出去算发成功；没发出去要带回原话并记日志。
 */
import { describe, expect, it, vi } from 'vitest';
import type { PluginHost } from '@host';
import { stopTask } from './center-actions';

function fakeHost() {
  const command = vi.fn<(op: string, payload: Record<string, unknown>) => Promise<unknown>>();
  const error = vi.fn();
  const host = { dispatch: { command }, log: { error } } as unknown as PluginHost;
  return { host, command, error };
}

describe('停下在跑的', () => {
  it('发的是派活 stopTask，带上件和会话；发出去就算发成功', async () => {
    const { host, command, error } = fakeHost();
    command.mockResolvedValue(undefined);
    await expect(stopTask(host, 't1', 's1')).resolves.toEqual({ ok: true, reply: {} });
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith('stopTask', { taskId: 't1', sessionId: 's1' });
    expect(error).not.toHaveBeenCalled();
  });

  it('命令没发出去时带回报错原话，并在日志里记一笔', async () => {
    const { host, command, error } = fakeHost();
    command.mockRejectedValue(new Error('风的后台服务暂时无法响应操作'));
    await expect(stopTask(host, 't1', 's1')).resolves.toEqual({
      ok: false,
      reason: '风的后台服务暂时无法响应操作',
    });
    expect(error).toHaveBeenCalledTimes(1);
  });
});

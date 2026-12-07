/**
 * 右栏的「停下」：走派活命令 stopTask，发出去算发成功；没发出去要带回原话并记日志。
 * 停住的件「接着做」走 center 命令 release，认同一 requestId 的回执。
 */
import { describe, expect, it, vi } from 'vitest';
import type { PluginHost } from '@host';
import { releaseTask, setAutoDispatch, stopTask } from './center-actions';

function fakeHost() {
  const command = vi.fn<(op: string, payload: Record<string, unknown>) => Promise<unknown>>();
  const error = vi.fn();
  const host = { dispatch: { command }, log: { error } } as unknown as PluginHost;
  return { host, command, error };
}

function fakeCenterHost() {
  let receive: ((event: unknown) => void) | null = null;
  const command = vi.fn<(payload: Record<string, unknown>) => Promise<void>>();
  command.mockResolvedValue(undefined);
  const error = vi.fn();
  const host = {
    events: {
      on: (_type: string, listener: (event: unknown) => void) => {
        receive = listener;
        return () => undefined;
      },
    },
    backend: { command },
    log: { error },
  } as unknown as PluginHost;
  return { host, command, error, receive: () => receive };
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

describe('停下的件接着做', () => {
  it('发的是 center 命令 release，带上件；同 requestId 的回执认下来', async () => {
    const { host, command, receive } = fakeCenterHost();
    const pending = releaseTask(host, 't1');
    expect(command).toHaveBeenCalledTimes(1);
    const payload = command.mock.calls[0]?.[0];
    expect(payload).toMatchObject({ op: 'center', action: 'release' });
    expect(payload?.['input']).toEqual({ taskId: 't1' });
    const requestId = payload?.['requestId'];
    expect(typeof requestId).toBe('string');
    const listener = receive();
    expect(listener).not.toBeNull();
    (listener as (event: unknown) => void)({
      type: 'task-board/state',
      state: {
        center: {
          lastResult: { requestId, ok: true, done: true },
        },
      },
    });
    await expect(pending).resolves.toEqual({
      ok: true,
      reply: { requestId, ok: true, done: true },
    });
  });
});

describe('「自动派给成员」开关', () => {
  it('关掉发 center 的 pause 带 requestId；后端拒了把原因带回来，不当成办成了', async () => {
    const { host, command, receive } = fakeCenterHost();
    const pending = setAutoDispatch(host, false);
    const payload = command.mock.calls[0]?.[0];
    expect(payload).toMatchObject({ op: 'center', action: 'pause' });
    const requestId = payload?.['requestId'];
    expect(typeof requestId).toBe('string');
    (receive() as (event: unknown) => void)({
      type: 'task-board/state',
      state: { center: { lastResult: { requestId, ok: false, error: '只有指挥能关' } } },
    });
    await expect(pending).resolves.toEqual({ ok: false, reason: '只有指挥能关' });
  });

  it('打开发的是 resume', () => {
    const { host, command } = fakeCenterHost();
    void setAutoDispatch(host, true);
    expect(command.mock.calls[0]?.[0]).toMatchObject({ op: 'center', action: 'resume' });
  });
});

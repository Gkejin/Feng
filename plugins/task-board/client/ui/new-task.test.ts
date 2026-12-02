import { describe, expect, it, vi } from 'vitest';
import type { PluginHost } from '@host';
import { publishReplyOf, publishTask, titleProblem } from './new-task';

describe('新任务标题检查', () => {
  it('空串和纯空格不能发，正常标题和刚好 120 字通过，超过 120 字要缩短', () => {
    expect(titleProblem('')).toBe('先写一句要做什么');
    expect(titleProblem('   ')).toBe('先写一句要做什么');
    expect(titleProblem('  写一句要做什么  ')).toBe('');
    expect(titleProblem('写'.repeat(120))).toBe('');
    expect(titleProblem('写'.repeat(121))).toBe('标题最多 120 个字，多的写进补充说明');
  });
});

describe('新任务回执辨认', () => {
  const requestId = 'req-1';

  it('同一个 requestId 的成功回执取出任务 id（state 包一层）', () => {
    const event = {
      type: 'task-board/state',
      state: {
        center: { lastResult: { requestId, ok: true, task: { id: 't-42' } } },
      },
    };
    expect(publishReplyOf(event, requestId)).toEqual({ ok: true, id: 't-42' });
  });

  it('同一个 requestId 的失败回执带出原因（不包 state）', () => {
    const event = {
      center: { lastResult: { requestId, ok: false, error: '标题重复' } },
    };
    expect(publishReplyOf(event, requestId)).toEqual({ ok: false, reason: '标题重复' });
  });

  it('别的 requestId 不算这次的回执', () => {
    const event = {
      state: {
        center: {
          lastResult: { requestId: 'req-other', ok: true, task: { id: 't-42' } },
        },
      },
    };
    expect(publishReplyOf(event, requestId)).toBeNull();
  });
});

describe('发新任务命令', () => {
  function fakeHost() {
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

  it('只送去掉空白的标题，补充说明为空时不带 goal；同 requestId 的回执给出 id', async () => {
    const { host, command, receive } = fakeHost();
    const pending = publishTask(host, '  写一句要做什么  ', '  ');
    expect(command).toHaveBeenCalledTimes(1);
    const payload = command.mock.calls[0]?.[0];
    expect(payload).toMatchObject({ op: 'center', action: 'publish' });
    expect(payload?.['input']).toEqual({ title: '写一句要做什么' });
    const requestId = payload?.['requestId'];
    expect(typeof requestId).toBe('string');
    const listener = receive();
    expect(listener).not.toBeNull();
    (listener as (event: unknown) => void)({
      type: 'task-board/state',
      state: {
        center: {
          lastResult: { requestId, ok: true, task: { id: 't-7' } },
        },
      },
    });
    await expect(pending).resolves.toEqual({ ok: true, id: 't-7' });
  });

  it('命令抛错时得到「任务中心没连上」', async () => {
    const { host, command, error } = fakeHost();
    command.mockRejectedValue(new Error('disconnected'));
    await expect(publishTask(host, '写一句要做什么', '')).resolves.toEqual({
      ok: false,
      reason: '任务中心没连上',
    });
    expect(error).toHaveBeenCalled();
  });
});

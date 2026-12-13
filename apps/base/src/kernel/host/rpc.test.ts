import { describe, expect, it } from 'vitest';
import {
  AppError,
  HOST_ERROR_GONE,
  HOST_ERROR_TIMEOUT,
  HOST_EVENT,
  HOST_RESPONSE,
} from '@feng/contracts';
import { createRpcClient } from './rpc';

describe('宿主 RPC', () => {
  it('请求带 requestId，响应按 requestId 匹配，成功带回结果', async () => {
    const sent: unknown[] = [];
    const client = createRpcClient({
      pluginId: 'p',
      send: (message: unknown) => {
        sent.push(message);
      },
    });
    const promise = client.request('ping', { x: 1 });
    const request = sent[0] as {
      type: string;
      pluginId: string;
      requestId: string;
      channel: string;
      payload: unknown;
    };
    expect(request).toMatchObject({
      type: 'host/request',
      pluginId: 'p',
      channel: 'ping',
      payload: { x: 1 },
    });
    expect(request.requestId).toContain('p-');
    expect(client.pendingCount).toBe(1);
    client.receive({
      type: HOST_RESPONSE,
      pluginId: 'p',
      requestId: request.requestId,
      ok: true,
      payload: { ok: true },
    });
    await expect(promise).resolves.toEqual({ ok: true });
    expect(client.pendingCount).toBe(0);
  });

  it('失败响应还原成带码的 AppError', async () => {
    const sent: unknown[] = [];
    const client = createRpcClient({ pluginId: 'p', send: (m: unknown) => sent.push(m) });
    const promise = client.request('missing');
    const request = sent[0] as { requestId: string };
    client.receive({
      type: HOST_RESPONSE,
      pluginId: 'p',
      requestId: request.requestId,
      ok: false,
      error: { code: 'NO_SUCH_SERVICE', message: '没这个服务' },
    });
    await expect(promise).rejects.toMatchObject({ code: 'NO_SUCH_SERVICE', message: '没这个服务' });
  });

  it('超时返回带 HOST_RPC_TIMEOUT 的 AppError，并清掉在途', async () => {
    const client = createRpcClient({ pluginId: 'p', timeoutMs: 20, send: () => undefined });
    await expect(client.request('hang')).rejects.toMatchObject({ code: HOST_ERROR_TIMEOUT });
    expect(client.pendingCount).toBe(0);
  });

  it('断开时把在途请求全部以 HOST_GONE 拒绝，之后请求也直接拒绝', async () => {
    const client = createRpcClient({ pluginId: 'p', timeoutMs: 1000, send: () => undefined });
    const promise = client.request('slow');
    expect(client.pendingCount).toBe(1);
    client.disconnect('exit code=1');
    await expect(promise).rejects.toMatchObject({ code: HOST_ERROR_GONE });
    expect(client.pendingCount).toBe(0);
    await expect(client.request('after')).rejects.toBeInstanceOf(AppError);
  });

  it('事件按序号投递，断裂触发一次 onGap，重复断开只拒绝一次', () => {
    const gaps: [number, number][] = [];
    const events: number[] = [];
    const client = createRpcClient({
      pluginId: 'p',
      send: () => undefined,
      onGap: (expected, actual) => gaps.push([expected, actual]),
      onEvent: (event) => events.push(event.seq),
    });
    client.receive({ type: HOST_EVENT, pluginId: 'p', seq: 1, event: 'e', payload: null });
    client.receive({ type: HOST_EVENT, pluginId: 'p', seq: 3, event: 'e', payload: null });
    client.receive({ type: HOST_EVENT, pluginId: 'p', seq: 4, event: 'e', payload: null });
    expect(events).toEqual([1, 3, 4]);
    expect(gaps).toEqual([[2, 3]]);
    expect(client.lastSeq).toBe(4);
    client.disconnect('first');
    client.disconnect('second');
  });

  it('发送抛错时请求立刻以 HOST_GONE 拒绝', async () => {
    const client = createRpcClient({
      pluginId: 'p',
      send: () => {
        throw new Error('ipc closed');
      },
    });
    await expect(client.request('x')).rejects.toMatchObject({ code: HOST_ERROR_GONE });
    expect(client.pendingCount).toBe(0);
  });

  it('不认识的响应 requestId 被忽略', () => {
    const client = createRpcClient({ pluginId: 'p', send: () => undefined });
    expect(() =>
      client.receive({
        type: HOST_RESPONSE,
        pluginId: 'p',
        requestId: 'unknown',
        ok: true,
        payload: 1,
      }),
    ).not.toThrow();
    expect(client.pendingCount).toBe(0);
  });
});

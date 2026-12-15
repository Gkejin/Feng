import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginHost } from '@host';
import {
  ask,
  isChangeEvent,
  NOT_READY_TEXT,
  replyOf,
  REPLY_TIMEOUT_MS,
  STATE_EVENT,
  TIMEOUT_TEXT,
  UNKNOWN_TEXT,
  type Reply,
} from './api';

describe('我的资源回执解析', () => {
  it('只认同一个 requestId；失败带中文原因，别处改过的标出来', () => {
    const ok = { type: STATE_EVENT, state: { requestId: 'a', ok: true, resources: [] } };
    expect(replyOf(ok, 'b')).toBeNull();
    expect(replyOf(ok, 'a')).toMatchObject({ ok: true, fields: { resources: [] } });
    expect(replyOf({ state: { requestId: 'a', ok: false, error: '先写上名称' } }, 'a')).toEqual({
      ok: false,
      error: '先写上名称',
      stale: false,
    });
    expect(
      replyOf({ state: { requestId: 'a', ok: false, stale: true, error: '改过' } }, 'a'),
    ).toMatchObject({ stale: true });
    expect(replyOf({ state: { requestId: 'a', ok: false } }, 'a')).toMatchObject({
      error: UNKNOWN_TEXT,
    });
    expect(replyOf('x', 'a')).toBeNull();
  });

  it('只有不带 requestId 的变更广播才算清单变了', () => {
    expect(isChangeEvent({ state: { requestId: '', ok: true, changed: true } })).toBe(true);
    expect(isChangeEvent({ state: { requestId: 'a', ok: true, changed: true } })).toBe(false);
    expect(isChangeEvent({ state: { requestId: '', ok: true } })).toBe(false);
    expect(isChangeEvent(null)).toBe(false);
  });
});

describe('我的资源发命令等回执', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('后端一直不回就按超时报，不抛', async () => {
    vi.useFakeTimers();
    const host = {
      events: { on: () => () => undefined },
      backend: { command: () => Promise.resolve({}) },
      log: { error: () => undefined },
    } as unknown as PluginHost;
    let reply: Reply | null = null;
    void ask(host, 'resources.list').then((value) => {
      reply = value;
    });
    await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS + 1);
    expect(reply).toEqual({ ok: false, error: TIMEOUT_TEXT, stale: false });
  });

  it('回执到了就收，监听随即撤掉；发出去的带上 op 和字段', async () => {
    let listener: ((event: unknown) => void) | null = null;
    const stop = vi.fn();
    const sent: Record<string, unknown>[] = [];
    const host = {
      events: {
        on: (_type: string, fn: (event: unknown) => void) => {
          listener = fn;
          return stop;
        },
      },
      backend: {
        command: (payload: Record<string, unknown>) => {
          sent.push(payload);
          queueMicrotask(() =>
            listener?.({ state: { requestId: payload['requestId'], ok: true, id: 'r1' } }),
          );
          return Promise.resolve({});
        },
      },
      log: { error: () => undefined },
    } as unknown as PluginHost;
    const reply = await ask(host, 'resources.remove', { id: 'r1' });
    expect(reply).toMatchObject({ ok: true, fields: { id: 'r1' } });
    expect(sent[0]).toMatchObject({ op: 'resources.remove', id: 'r1' });
    expect(stop).toHaveBeenCalled();
  });

  it('命令发不出去回「还没准备好」', async () => {
    const host = {
      events: { on: () => () => undefined },
      backend: { command: () => Promise.reject(new Error('down')) },
      log: { error: vi.fn() },
    } as unknown as PluginHost;
    expect(await ask(host, 'resources.add')).toEqual({
      ok: false,
      error: NOT_READY_TEXT,
      stale: false,
    });
  });
});

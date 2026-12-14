import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginHost } from '@host';
import {
  ask,
  changesList,
  countsOf,
  entriesOf,
  projectsOf,
  replyOf,
  REPLY_TIMEOUT_MS,
  TIMEOUT_TEXT,
  type Reply,
} from './api';

describe('随手记回执解析', () => {
  it('只认同一个 requestId；失败带中文原因', () => {
    const ok = { type: 'quick-memo/state', state: { requestId: 'a', ok: true, n: 1 } };
    expect(replyOf(ok, 'b')).toBeNull();
    expect(replyOf(ok, 'a')).toMatchObject({ ok: true });
    expect(replyOf({ state: { requestId: 'a', ok: false, error: '出错了' } }, 'a')).toEqual({
      ok: false,
      error: '出错了',
    });
    expect(replyOf({ state: { requestId: 'a', ok: false } }, 'a')).toMatchObject({ ok: false });
  });

  it('条目只留认得的字段：附件只认「附件/」下，空来源当没有', () => {
    const entries = entriesOf([
      {
        id: 'a',
        text: '甲',
        status: 'archived',
        attachments: ['附件/x.png', '/别处/y.png', 3],
        source: { title: '', app: '' },
      },
      { id: '', text: '没 id' },
      { id: 'b', text: 2 },
      'x',
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      status: 'archived',
      attachments: ['附件/x.png'],
      source: null,
    });
    expect(entriesOf(null)).toEqual([]);
  });

  it('条数与项目候选的兜底', () => {
    expect(countsOf({ pending: 2, trashed: 'x' })).toEqual({
      pending: 2,
      dispatched: 0,
      archived: 0,
      trashed: 0,
    });
    expect(projectsOf({ registry: ['风', 1], history: 'x' })).toEqual({
      registry: ['风'],
      registryAvailable: false,
      history: [],
      taskCenterAvailable: false,
    });
  });

  it('成功的改动才算列表变了；草稿只有真发出去才算', () => {
    expect(changesList({ state: { ok: true, op: 'memo.add' } })).toBe(true);
    expect(changesList({ state: { ok: false, op: 'memo.add' } })).toBe(false);
    expect(changesList({ state: { ok: true, op: 'memo.list' } })).toBe(false);
    expect(changesList({ state: { ok: true, op: 'memo.taskDraft' } })).toBe(false);
    expect(changesList({ state: { ok: true, op: 'memo.taskDraft', published: true } })).toBe(true);
  });
});

describe('随手记发命令等回执', () => {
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
    void ask(host, 'memo.list').then((value) => {
      reply = value;
    });
    await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS + 1);
    expect(reply).toEqual({ ok: false, error: TIMEOUT_TEXT });
  });

  it('回执到了就收，监听随即撤掉', async () => {
    let listener: ((event: unknown) => void) | null = null;
    const stop = vi.fn();
    const host = {
      events: {
        on: (_type: string, fn: (event: unknown) => void) => {
          listener = fn;
          return stop;
        },
      },
      backend: {
        command: (payload: Record<string, unknown>) => {
          queueMicrotask(() =>
            listener?.({ state: { requestId: payload['requestId'], ok: true, done: 1 } }),
          );
          return Promise.resolve({});
        },
      },
      log: { error: () => undefined },
    } as unknown as PluginHost;
    const reply = await ask(host, 'memo.add', { text: '甲' });
    expect(reply.ok).toBe(true);
    expect(stop).toHaveBeenCalled();
  });

  it('命令发不出去回「还没准备好」', async () => {
    const host = {
      events: { on: () => () => undefined },
      backend: { command: () => Promise.reject(new Error('down')) },
      log: { error: vi.fn() },
    } as unknown as PluginHost;
    const reply = await ask(host, 'memo.add');
    expect(reply).toMatchObject({ ok: false });
  });
});

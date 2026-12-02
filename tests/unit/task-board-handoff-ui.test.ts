import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginHost } from '../../apps/ui/src/host/define';
import {
  deliveryFile,
  exportHandoff,
  exportResultOf,
  handoffReplyOf,
} from '../../plugins/task-board/client/ui/handoff';

type Listener = (event: unknown) => void;

function fakeHost(
  respond: (payload: Record<string, unknown>) => Promise<unknown> = () => Promise.resolve({}),
) {
  const listeners: { type: string; fn: Listener }[] = [];
  const payloads: Record<string, unknown>[] = [];
  const logError = vi.fn();
  const on = vi.fn((type: string, fn: Listener) => {
    const entry = { type, fn };
    listeners.push(entry);
    return () => {
      const index = listeners.indexOf(entry);
      if (index >= 0) listeners.splice(index, 1);
    };
  });
  const command = vi.fn((payload: Record<string, unknown>) => {
    payloads.push(payload);
    return respond(payload);
  });
  const host = {
    pluginId: 'task-board',
    events: { on },
    backend: { command },
    log: { error: logError },
  } as unknown as PluginHost;
  return {
    host,
    on,
    command,
    logError,
    payloads,
    /** 把一条事件派给注册的监听，模拟外壳推 task-board/state。 */
    emit: (event: unknown): void => {
      for (const { fn } of [...listeners]) fn(event);
    },
    requestIdOf: (index = 0): string => {
      const value = payloads[index]?.['requestId'];
      if (typeof value !== 'string') throw new Error('命令里没带 requestId');
      return value;
    },
    listenerCount: (): number => listeners.length,
  };
}

describe('handoffReplyOf 认回执', () => {
  it('state 包一层、不包都认', () => {
    expect(handoffReplyOf({ state: { handoff: { requestId: 'r1', ok: true } } }, 'r1')).toEqual({
      requestId: 'r1',
      ok: true,
    });
    expect(handoffReplyOf({ handoff: { requestId: 'r1', ok: false } }, 'r1')).toEqual({
      requestId: 'r1',
      ok: false,
    });
  });

  it('requestId 对不上、handoff 不是对象都不要', () => {
    expect(handoffReplyOf({ state: { handoff: { requestId: 'r2' } } }, 'r1')).toBeNull();
    expect(handoffReplyOf({ handoff: 'r1' }, 'r1')).toBeNull();
    expect(handoffReplyOf({ handoff: [1, 2] }, 'r1')).toBeNull();
    expect(handoffReplyOf({ state: { handoff: null } }, 'r1')).toBeNull();
    expect(handoffReplyOf(null, 'r1')).toBeNull();
    expect(handoffReplyOf('r1', 'r1')).toBeNull();
  });
});

describe('exportResultOf 把回执换成界面用的结果', () => {
  it('成功：copied 是文件清单就取个数，非字符串的 missing 丢掉', () => {
    expect(
      exportResultOf({
        ok: true,
        folder: 'D:/交付',
        copied: ['a.md', 'b.png'],
        missing: ['c.md', 7, null],
      }),
    ).toEqual({ ok: true, folder: 'D:/交付', copied: 2, missing: ['c.md'] });
  });

  it('成功：copied 已经是数字就用它，缺的补空', () => {
    expect(exportResultOf({ ok: true, copied: 3 })).toEqual({
      ok: true,
      folder: '',
      copied: 3,
      missing: [],
    });
    expect(exportResultOf({ ok: true, copied: '3', missing: 'x' })).toEqual({
      ok: true,
      folder: '',
      copied: 0,
      missing: [],
    });
  });

  it('取消', () => {
    expect(exportResultOf({ ok: false, canceled: true })).toEqual({
      ok: false,
      canceled: true,
      reason: '没选存到哪',
    });
  });

  it('失败先取 error 再取 reason，都没有就说原因不明', () => {
    expect(exportResultOf({ ok: false, error: '磁盘满了', reason: '旧话' })).toEqual({
      ok: false,
      reason: '磁盘满了',
    });
    expect(exportResultOf({ ok: false, reason: '没权限' })).toEqual({
      ok: false,
      reason: '没权限',
    });
    expect(exportResultOf({ ok: false })).toEqual({ ok: false, reason: '原因不明' });
    expect(exportResultOf({ ok: false, error: '  ' })).toEqual({
      ok: false,
      reason: '原因不明',
    });
  });
});

describe('exportHandoff 发命令等回执', () => {
  it('载荷带 op、requestId、taskId，收到同一个 requestId 的回执就 resolve', async () => {
    const fake = fakeHost();
    const done = exportHandoff(fake.host, 't-1');
    expect(fake.on).toHaveBeenCalledTimes(1);
    expect(fake.on.mock.calls[0]?.[0]).toBe('task-board/state');
    expect(fake.payloads[0]).toEqual({
      op: 'exportHandoff',
      taskId: 't-1',
      requestId: fake.requestIdOf(),
    });
    fake.emit({
      state: {
        handoff: {
          requestId: fake.requestIdOf(),
          ok: true,
          folder: 'D:/交付',
          copied: ['a.md'],
          missing: [],
        },
      },
    });
    await expect(done).resolves.toEqual({
      ok: true,
      folder: 'D:/交付',
      copied: 1,
      missing: [],
    });
    expect(fake.listenerCount()).toBe(0);
  });

  it('backend.command 拒绝时回失败，并记一条日志', async () => {
    const fake = fakeHost(() => Promise.reject(new Error('没连上')));
    await expect(exportHandoff(fake.host, 't-1')).resolves.toEqual({
      ok: false,
      reason: '任务中心没连上',
    });
    expect(fake.logError).toHaveBeenCalledTimes(1);
    expect(fake.listenerCount()).toBe(0);
  });
});

describe('deliveryFile 发命令等回执', () => {
  it('载荷带 op、requestId、taskId、relative、action，成功回 ok', async () => {
    const fake = fakeHost();
    const done = deliveryFile(fake.host, 't-2', '素材/方案.md', 'reveal');
    expect(fake.payloads[0]).toEqual({
      op: 'deliveryFile',
      taskId: 't-2',
      relative: '素材/方案.md',
      action: 'reveal',
      requestId: fake.requestIdOf(),
    });
    fake.emit({ state: { handoff: { requestId: fake.requestIdOf(), ok: true } } });
    await expect(done).resolves.toEqual({ ok: true });
  });

  it('失败时先取 reason 再取 error，都没有就说原因不明', async () => {
    const withReason = fakeHost();
    const a = deliveryFile(withReason.host, 't-2', '素材/a.md', 'open');
    withReason.emit({
      state: { handoff: { requestId: withReason.requestIdOf(), ok: false, reason: '文件不见了' } },
    });
    await expect(a).resolves.toEqual({ ok: false, reason: '文件不见了' });

    const withError = fakeHost();
    const b = deliveryFile(withError.host, 't-2', '素材/a.md', 'open');
    withError.emit({
      state: { handoff: { requestId: withError.requestIdOf(), ok: false, error: '打不开' } },
    });
    await expect(b).resolves.toEqual({ ok: false, reason: '打不开' });

    const noReason = fakeHost();
    const c = deliveryFile(noReason.host, 't-2', '素材/a.md', 'copyPath');
    noReason.emit({ state: { handoff: { requestId: noReason.requestIdOf(), ok: false } } });
    await expect(c).resolves.toEqual({ ok: false, reason: '原因不明' });
  });

  it('backend.command 拒绝时回失败', async () => {
    const fake = fakeHost(() => Promise.reject(new Error('没连上')));
    await expect(deliveryFile(fake.host, 't-2', '素材/a.md', 'open')).resolves.toEqual({
      ok: false,
      reason: '任务中心没连上',
    });
  });
});

describe('deliveryFile 30 秒等不到回执', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('差 1 毫秒还等着，满 30 秒回超时并摘掉监听', async () => {
    vi.useFakeTimers();
    const fake = fakeHost();
    let settled = false;
    const done = deliveryFile(fake.host, 't-3', '素材/a.md', 'open').then((result) => {
      settled = true;
      return result;
    });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(settled).toBe(false);
    expect(fake.listenerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(done).resolves.toEqual({ ok: false, reason: '任务中心一直没回话，再试一次' });
    expect(fake.listenerCount()).toBe(0);
  });
});

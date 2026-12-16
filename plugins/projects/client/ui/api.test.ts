import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginHost } from '@host';
import { ask, isChangeEvent, replyOf, replyTimeoutOf, TIMEOUT_TEXT, UNKNOWN_TEXT } from './api';

function fakeHost(
  command: (payload: Record<string, unknown>) => Promise<unknown> = () => Promise.resolve({}),
) {
  let listener: ((event: Record<string, unknown>) => void) | undefined;
  const host = {
    pluginId: 'projects',
    events: {
      on: (_type: string, fn: (event: Record<string, unknown>) => void) => {
        listener = fn;
        return () => {
          if (listener === fn) listener = undefined;
        };
      },
    },
    backend: { command: vi.fn(command) },
    log: { error: vi.fn() },
  } as unknown as PluginHost;
  return { host, emit: (event: Record<string, unknown>) => listener?.(event) };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('项目页命令回执', () => {
  it('replyOf 只认同一个 requestId，空 id 不认', () => {
    expect(replyOf({ state: { requestId: 'r1', ok: true, x: 1 } }, 'r1')).toEqual({
      ok: true,
      fields: { requestId: 'r1', ok: true, x: 1 },
    });
    expect(replyOf({ state: { requestId: 'r2', ok: true } }, 'r1')).toBeNull();
    expect(replyOf({ state: { requestId: '', ok: true } }, '')).toBeNull();
    expect(replyOf({ state: { requestId: 'r1', ok: false } }, 'r1')).toEqual({
      ok: false,
      error: UNKNOWN_TEXT,
    });
    expect(
      replyOf({ state: { requestId: 'r1', ok: false, error: '清单里没有这个项目' } }, 'r1'),
    ).toEqual({
      ok: false,
      error: '清单里没有这个项目',
    });
  });

  it('变更事件：没有 requestId、带 changed', () => {
    expect(isChangeEvent({ state: { requestId: '', changed: true } })).toBe(true);
    expect(isChangeEvent({ state: { requestId: 'r1', changed: true } })).toBe(false);
    expect(isChangeEvent(null)).toBe(false);
  });

  it('超时：选文件夹按人选的工夫算，体检按扫文件算', () => {
    expect(replyTimeoutOf('projects.inspect', { pick: true })).toBeGreaterThan(
      replyTimeoutOf('projects.gate'),
    );
    expect(replyTimeoutOf('projects.gate')).toBeGreaterThan(replyTimeoutOf('projects.list'));
    // 找项目要翻文件夹，不能按读清单的 15 秒算超时
    expect(replyTimeoutOf('projects.discover')).toBeGreaterThan(replyTimeoutOf('projects.list'));
  });

  it('ask 收到回执就回，超时回中文提示，发不出去也不抛', async () => {
    const ok = fakeHost();
    const pending = ask(ok.host, 'projects.list');
    const sent = (ok.host.backend.command as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    ok.emit({ state: { requestId: sent['requestId'], ok: true, projects: [] } });
    await expect(pending).resolves.toMatchObject({ ok: true });

    vi.useFakeTimers();
    const slow = fakeHost();
    const waiting = ask(slow.host, 'projects.list');
    vi.advanceTimersByTime(16_000);
    await expect(waiting).resolves.toEqual({ ok: false, error: TIMEOUT_TEXT });
    vi.useRealTimers();

    const broken = fakeHost(() => Promise.reject(new Error('down')));
    await expect(ask(broken.host, 'projects.list')).resolves.toMatchObject({ ok: false });
  });
});

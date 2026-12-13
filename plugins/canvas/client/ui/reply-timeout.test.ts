import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginHost } from '@host';
import { ask, replyTimeoutOf, type Reply } from './api';

function fakeHost(): PluginHost {
  return {
    pluginId: 'canvas',
    events: { on: () => () => undefined },
    backend: { command: () => Promise.resolve({}) },
    log: { error: () => undefined },
  } as unknown as PluginHost;
}

describe('画布命令等回执的时限', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('导入、导出要等人在系统窗口里选文件或文件夹：不按 15 秒算没响应', () => {
    expect(replyTimeoutOf('canvas.save')).toBe(15_000);
    expect(replyTimeoutOf('canvas.export')).toBeGreaterThanOrEqual(10 * 60_000);
    expect(replyTimeoutOf('canvas.import')).toBeGreaterThanOrEqual(10 * 60_000);
  });

  it('导出时人选文件夹选了半分钟，回执还没来也不先报「画布没有响应」', async () => {
    vi.useFakeTimers();
    let reply: Reply | null = null;
    void ask(fakeHost(), 'canvas.export', { name: '甲', files: [] }).then((value) => {
      reply = value;
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reply).toBeNull();
  });
});

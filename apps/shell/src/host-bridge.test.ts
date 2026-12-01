import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import type { HostAskRequest } from '@feng/contracts';
import { handleHostRequest, safeFileName, type HostBridgeDeps } from './host-bridge';

function deps(overrides: Partial<HostBridgeDeps> = {}) {
  const replies: { pluginId: string; payload: Record<string, unknown> }[] = [];
  const written: { path: string; text: string }[] = [];
  const revealed: string[] = [];
  const analyzed: Buffer[] = [];
  const saveDialog = vi.fn(() => Promise.resolve<string | null>('D:/导出/群.md'));
  const base: HostBridgeDeps = {
    saveDialog,
    pickFolder: vi.fn(() => Promise.resolve('D:/资料')),
    writeText: (path, text) => {
      written.push({ path, text });
      return Promise.resolve();
    },
    reveal: (path) => {
      revealed.push(path);
    },
    reply: (pluginId, payload) => {
      replies.push({ pluginId, payload });
      return Promise.resolve();
    },
    analyzeImage: (buffer) => {
      analyzed.push(Buffer.from(buffer));
      return {
        width: 640,
        height: 480,
        color: 'blue',
        style: '柔和',
        thumbnail: 'data:image/png;base64,YWJj',
      };
    },
    ...overrides,
  };
  return { base, saveDialog, replies, written, revealed, analyzed };
}

function request(op: HostAskRequest['op'], args: Record<string, unknown> = {}): HostAskRequest {
  return { type: 'host/request', pluginId: 'groups', requestId: 'r1', op, args };
}

describe('本体替插件代办', () => {
  it('文件名去掉 Windows 不认的字符，什么都不剩用备用名', () => {
    expect(safeFileName('a/b:c?', '导出')).toBe('a b c');
    expect(safeFileName(' ..  ', '导出')).toBe('导出');
    expect(safeFileName('长'.repeat(80), '导出')).toHaveLength(60);
  });

  it('另存为：写进用户选的位置、选中它、回结果；点了取消回 canceled', async () => {
    const d = deps();
    await handleHostRequest(
      request('saveTextFile', { name: '群:记录', extension: '.md', text: '内容' }),
      d.base,
    );
    expect(d.saveDialog).toHaveBeenCalledWith({
      title: '存到哪里',
      defaultName: '群 记录.md',
      extensions: ['md'],
    });
    expect(d.written).toEqual([{ path: 'D:/导出/群.md', text: '内容' }]);
    expect(d.revealed).toEqual(['D:/导出/群.md']);
    expect(d.replies[0]).toEqual({
      pluginId: 'groups',
      payload: { requestId: 'r1', ok: true, result: { path: 'D:/导出/群.md' } },
    });

    const canceled = deps({ saveDialog: () => Promise.resolve(null) });
    await handleHostRequest(request('saveTextFile'), canceled.base);
    expect(canceled.replies[0]?.payload['result']).toEqual({ canceled: true });
    expect(canceled.written).toEqual([]);
  });

  it('选文件夹、在资源管理器里打开；没给位置或办不成都回错误，不让插件干等', async () => {
    const d = deps();
    await handleHostRequest(request('pickFolder'), d.base);
    expect(d.replies[0]?.payload['result']).toEqual({ path: 'D:/资料' });
    const none = deps({ pickFolder: () => Promise.resolve(null) });
    await handleHostRequest(request('pickFolder'), none.base);
    expect(none.replies[0]?.payload['result']).toEqual({ canceled: true });

    await handleHostRequest(request('revealPath', { path: 'D:/资料' }), d.base);
    expect(d.revealed).toEqual(['D:/资料']);
    await handleHostRequest(request('revealPath'), d.base);
    expect(d.replies.at(-1)?.payload).toEqual({
      requestId: 'r1',
      ok: false,
      error: '没给要打开的位置',
    });
    const broken = deps({ writeText: () => Promise.reject(new Error('磁盘满了')) });
    await handleHostRequest(request('saveTextFile', { text: 'x' }), broken.base);
    expect(broken.replies[0]?.payload['error']).toBe('磁盘满了');
  });

  it('分析图片：base64 或字节数组入参，只回普通 JSON', async () => {
    const d = deps();
    await handleHostRequest(
      request('analyzeImage', { base64: Buffer.from([1, 2, 3]).toString('base64') }),
      d.base,
    );
    expect(d.analyzed).toEqual([Buffer.from([1, 2, 3])]);
    expect(d.replies[0]).toEqual({
      pluginId: 'groups',
      payload: {
        requestId: 'r1',
        ok: true,
        result: {
          width: 640,
          height: 480,
          color: 'blue',
          style: '柔和',
          thumbnail: 'data:image/png;base64,YWJj',
        },
      },
    });

    const arr = deps();
    await handleHostRequest(request('analyzeImage', { bytes: [4, 5, 6] }), arr.base);
    expect(arr.analyzed).toEqual([Buffer.from([4, 5, 6])]);

    const prefixed = deps();
    await handleHostRequest(
      request('analyzeImage', {
        base64: 'data:image/png;base64,' + Buffer.from([7]).toString('base64'),
      }),
      prefixed.base,
    );
    expect(prefixed.analyzed).toEqual([Buffer.from([7])]);
  });

  it('图片太大、格式不对、没给数据或超时都回错误', async () => {
    const big = deps();
    await handleHostRequest(
      request('analyzeImage', { bytes: new Array(10 * 1024 * 1024 + 1) }),
      big.base,
    );
    expect(big.replies[0]?.payload['ok']).toBe(false);
    expect(String(big.replies[0]?.payload['error'])).toContain('太大');
    expect(big.analyzed).toEqual([]);

    const bad = deps();
    await handleHostRequest(request('analyzeImage', { base64: '!!!' }), bad.base);
    expect(String(bad.replies[0]?.payload['error'])).toContain('base64');

    const noData = deps();
    await handleHostRequest(request('analyzeImage'), noData.base);
    expect(String(noData.replies[0]?.payload['error'])).toContain('没给图片');

    vi.useFakeTimers();
    try {
      const slow = deps({ analyzeImage: () => new Promise(() => {}) });
      const pending = handleHostRequest(request('analyzeImage', { bytes: [1] }), slow.base);
      await vi.advanceTimersByTimeAsync(10_000);
      await pending;
      expect(String(slow.replies[0]?.payload['error'])).toContain('超时');
    } finally {
      vi.useRealTimers();
    }
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  HOME_UNKNOWN_TEXT,
  homeCreateFailedText,
  settleMemoryHome,
  type HomeDeps,
} from './memory-home-choice';

function deps(overrides: Partial<HomeDeps> = {}): HomeDeps {
  return {
    getState: () => Promise.resolve({ needsChoice: false, dir: 'D:/我的' }),
    createBlank: () => Promise.resolve({ ok: true, dir: 'D:/我的' }),
    wait: () => Promise.resolve(),
    alive: () => true,
    reasonOf: (error) => (error instanceof Error ? error.message : String(error)),
    ...overrides,
  };
}

const offline = () => Promise.reject(new Error('连不上风的后台，稍后再试'));

describe('第一次打开问记忆接在哪', () => {
  it('第一次问报连不上、第二次问到了：不弹错', async () => {
    const getState = vi
      .fn()
      .mockImplementationOnce(offline)
      .mockResolvedValueOnce({ needsChoice: false, dir: 'D:/我的' });
    const wait = vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());
    expect(await settleMemoryHome(deps({ getState, wait }))).toEqual({ kind: 'ready' });
    expect(wait).toHaveBeenCalledWith(2000);
    expect(getState).toHaveBeenCalledTimes(2);
  });

  it('一直问不到：隔 2、5、10 秒再问三次，最后说查不到，不叫人重选', async () => {
    const getState = vi.fn(offline);
    const wait = vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());
    const createBlank = vi.fn();
    expect(await settleMemoryHome(deps({ getState, wait, createBlank }))).toEqual({
      kind: 'unknown',
    });
    expect(getState).toHaveBeenCalledTimes(4);
    expect(wait.mock.calls.map(([ms]) => ms)).toEqual([2000, 5000, 10_000]);
    expect(createBlank).not.toHaveBeenCalled();
    expect(HOME_UNKNOWN_TEXT).not.toContain('选');
  });

  it('确实要建、又没建成：叫人去记忆页的设置里重选', async () => {
    const outcome = await settleMemoryHome(
      deps({
        getState: () => Promise.resolve({ needsChoice: true, dir: 'D:/我的' }),
        createBlank: () => Promise.resolve({ ok: false, reason: '文件夹没有写权限。' }),
      }),
    );
    expect(outcome).toEqual({ kind: 'create-failed', reason: '文件夹没有写权限。' });
    expect(homeCreateFailedText('文件夹没有写权限。')).toBe(
      '没能建好记忆文件夹：文件夹没有写权限。到记忆页右上角「设置」里再选一次',
    );
  });

  it('要建就建，建好了说记在哪；卡片卸了就不往下做', async () => {
    expect(
      await settleMemoryHome(
        deps({ getState: () => Promise.resolve({ needsChoice: true, dir: 'D:/我的' }) }),
      ),
    ).toEqual({ kind: 'created', dir: 'D:/我的' });
    expect(await settleMemoryHome(deps({ getState: offline, alive: () => false }))).toBeNull();
  });
});

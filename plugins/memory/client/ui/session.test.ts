import { describe, expect, it, vi } from 'vitest';
import {
  createLocalStore,
  dropSuggestion,
  pushRemoteNow,
  remoteRejectReason,
  saveRemoteSettings,
  setRemoteDraft,
  startMemory,
  type MemoryBridge,
} from './session';

/** 一个假的记忆桥：设置按给的回包回，命令都记下来。 */
function fakeBridge(patchResult: unknown) {
  const command = vi.fn<(payload: Record<string, unknown>) => Promise<unknown>>(() =>
    Promise.resolve(undefined),
  );
  const patchSettings = vi.fn<(values: Record<string, unknown>) => Promise<unknown>>(() =>
    Promise.resolve(patchResult),
  );
  const bridge: MemoryBridge = {
    command,
    subscribe: () => () => undefined,
    getSettings: () => Promise.resolve({ values: {} }),
    patchSettings,
  };
  return { bridge, command, patchSettings };
}

const REJECTED = { applied: ['memory.gitAutoPush'], rejected: [{ applied: false, message: 'x' }] };
const ACCEPTED = { applied: ['memory.gitRemoteUrl', 'memory.gitAutoPush'], rejected: [] };

/** 等这一轮的承诺链都跑完。 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('复查建议忽略', () => {
  it('点忽略后先在界面上拿掉这条，不等后端重扫', async () => {
    const store = createLocalStore();
    const { bridge } = fakeBridge(ACCEPTED);
    const stop = startMemory(store, bridge);
    await settle();
    store.setState((state) => ({
      ...state,
      review: {
        checkedAt: 1,
        sessionsScanned: 2,
        issues: [],
        suggestions: [
          {
            id: 'keep',
            text: '先查缓存再查数据库',
            count: 3,
            sessions: [],
            firstSeenAt: 1,
            lastSeenAt: 2,
            suggestedLabel: '缓存',
          },
          {
            id: 'drop',
            text: '先查数据库再查缓存',
            count: 3,
            sessions: [],
            firstSeenAt: 1,
            lastSeenAt: 2,
            suggestedLabel: '数据库',
          },
        ],
      },
    }));
    dropSuggestion('drop');
    expect(store.getState().review?.suggestions.map((item) => item.id)).toEqual(['keep']);
    stop();
  });

  it('后端慢一拍把已忽略的建议又送回来，界面也不再显示', async () => {
    const store = createLocalStore();
    const handlers: ((event: Record<string, unknown>) => void)[] = [];
    const bridge: MemoryBridge = {
      command: () => Promise.resolve(undefined),
      subscribe: (handler) => {
        handlers.push(handler);
        return () => undefined;
      },
      getSettings: () => Promise.resolve({ values: {} }),
      patchSettings: () => Promise.resolve(undefined),
    };
    const stop = startMemory(store, bridge);
    await settle();
    const suggestions = [
      {
        id: 'keep',
        text: '先查缓存再查数据库',
        count: 3,
        sessions: [],
        firstSeenAt: 1,
        lastSeenAt: 2,
        suggestedLabel: '缓存',
      },
      {
        id: 'drop',
        text: '先查数据库再查缓存',
        count: 3,
        sessions: [],
        firstSeenAt: 1,
        lastSeenAt: 2,
        suggestedLabel: '数据库',
      },
    ];
    store.setState((state) => ({
      ...state,
      review: { checkedAt: 1, sessionsScanned: 2, issues: [], suggestions },
    }));
    dropSuggestion('drop');
    handlers[0]?.({
      type: 'memory/state',
      pluginId: 'memory',
      state: {
        op: 'reviewSessions',
        blocks: [],
        changes: [],
        review: { checkedAt: 2, sessionsScanned: 3, issues: [], suggestions },
      },
    });
    expect(store.getState().review?.suggestions.map((item) => item.id)).toEqual(['keep']);
    stop();
  });
});

describe('远程仓库地址被设置拒收', () => {
  it('带账号密码、带空格各说一句中文原因；没被拒回空串', () => {
    expect(remoteRejectReason('https://user:pass@example.invalid/a.git', REJECTED)).toBe(
      '地址里不要放账号密码，登录交给 Git 自己的凭据管理',
    );
    expect(remoteRejectReason('file:///C:/有 空格/a.git', REJECTED)).toBe('地址里不能有空格');
    expect(remoteRejectReason('https://example.invalid/a.git', ACCEPTED)).toBe('');
    expect(remoteRejectReason('https://example.invalid/a.git', undefined)).toBe('');
  });

  it('点保存：被拒时不说已保存，原因写出来，输入框里还是用户填的', async () => {
    const store = createLocalStore();
    const { bridge, command } = fakeBridge(REJECTED);
    const stop = startMemory(store, bridge);
    await settle();
    command.mockClear();
    setRemoteDraft('https://user:pass@example.invalid/a.git', false);
    saveRemoteSettings();
    await settle();
    const state = store.getState();
    expect(state.notice).not.toBe('远程同步设置已保存');
    expect(state.remoteError).toBe('地址里不要放账号密码，登录交给 Git 自己的凭据管理');
    expect(state.remoteUrl).toBe('https://user:pass@example.invalid/a.git');
    expect(state.remoteLoading).toBe(false);
    stop();
  });

  it('点立即上传：地址被拒就不发上传；存成了才发', async () => {
    const store = createLocalStore();
    const rejected = fakeBridge(REJECTED);
    let stop = startMemory(store, rejected.bridge);
    await settle();
    rejected.command.mockClear();
    setRemoteDraft('file:///C:/有 空格/a.git', false);
    pushRemoteNow();
    await settle();
    expect(rejected.command).not.toHaveBeenCalledWith({ op: 'remoteSync' });
    expect(store.getState().remoteError).toBe('地址里不能有空格');
    expect(store.getState().remoteLoading).toBe(false);
    stop();

    const accepted = fakeBridge(ACCEPTED);
    stop = startMemory(store, accepted.bridge);
    await settle();
    setRemoteDraft('https://example.invalid/a.git', false);
    pushRemoteNow();
    await settle();
    expect(accepted.command).toHaveBeenCalledWith({ op: 'remoteSync' });
    expect(store.getState().remoteError).toBe('');
    stop();
  });
});

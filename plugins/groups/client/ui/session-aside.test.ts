import { afterEach, describe, expect, it } from 'vitest';
import { shownSessionId, WORKSPACE, type PluginHost, type WorkspaceService } from '@host';
import { FORK_FAILED, openSession, restoreAvailable, startGroups } from './session';

type Listener = (event: Record<string, unknown>) => void;

const GROUPS = [{ id: 'g-a', name: '甲群', members: [] }];
const BASE = [{ id: 's-a', groupId: 'g-a', title: '原对话', updatedAt: 10 }];

function state(sessions: readonly Record<string, unknown>[]) {
  return { type: 'groups/state', state: { groups: GROUPS, activeGroupId: 'g-a', sessions } };
}

/**
 * 假宿主：命令记下来。分叉照后端的样子推回带新对话的状态（forkOk 为 false 时不推，等于后端没分成）；
 * 发问题在 sendFails 时被拒；登记的命令记在 commands 里，收回就去掉。
 */
function fakeHost(options: { forkOk?: boolean; sendFails?: boolean } = {}) {
  const listeners = new Map<string, Listener[]>();
  const sent: Record<string, unknown>[] = [];
  const services = new Map<string, unknown>();
  const commands = new Set<string>();
  let sessions: readonly Record<string, unknown>[] = BASE;
  const push = (type: string, event: Record<string, unknown>) => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  const host = {
    pluginId: 'groups',
    events: {
      on: (type: string, listener: Listener) => {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
        return () => undefined;
      },
    },
    backend: {
      command: (payload: Record<string, unknown>) => {
        sent.push(payload);
        if (payload['op'] === 'forkSession' && options.forkOk !== false) {
          sessions = [
            ...sessions,
            { id: payload['id'], groupId: 'g-a', title: '分叉', updatedAt: 20 },
          ];
          push('groups/state', state(sessions));
        }
        if (payload['op'] === 'send' && options.sendFails === true) {
          return Promise.reject(new Error('后台没连上'));
        }
        return Promise.resolve(undefined);
      },
    },
    connection: { on: () => () => undefined },
    services: {
      provide: (ref: { id: string }, impl: unknown) => {
        services.set(ref.id, impl);
        return () => services.delete(ref.id);
      },
      get: (ref: { id: string }) => services.get(ref.id),
    },
    commands: {
      register: (id: string) => {
        commands.add(id);
        return () => commands.delete(id);
      },
    },
    navigation: { handle: () => () => undefined },
    log: { error: () => undefined, info: () => undefined, warn: () => undefined },
  } as unknown as PluginHost;
  return {
    host,
    sent,
    push,
    commands,
    workspace: () => services.get(WORKSPACE.id) as WorkspaceService,
  };
}

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
});

describe('旁问和分叉：没成时不留空分叉、不跳过去', () => {
  it('旁问的问题没发出去：刚建的空分叉彻底删掉，人留在原对话，原因交给旁问框', async () => {
    const { host, sent, push, workspace } = fakeHost({ sendFails: true });
    stop = startGroups(host);
    push('groups/state', state(BASE));
    openSession('s-a');
    const ws = workspace();
    await expect(ws.askAside('s-a', '这个怎么办')).rejects.toThrow('后台没连上');
    const fork = sent.find((payload) => payload['op'] === 'forkSession');
    expect(sent).toContainEqual({ op: 'purgeSession', sessionId: fork?.['id'] });
    expect(shownSessionId(ws.store.getState())).toBe('s-a');
  });

  it('旁问发出去了：停到新分出的对话上', async () => {
    const { host, sent, push, workspace } = fakeHost();
    stop = startGroups(host);
    push('groups/state', state(BASE));
    openSession('s-a');
    const ws = workspace();
    await expect(ws.askAside('s-a', '这个怎么办')).resolves.toBe(true);
    const fork = sent.find((payload) => payload['op'] === 'forkSession');
    // 旁问就是侧边会话：带 mode: 'side'，后端记 kind: 'side'、照抄原会话的档和文件夹。
    expect(fork?.['mode']).toBe('side');
    expect(shownSessionId(ws.store.getState())).toBe(fork?.['id']);
    expect(sent.some((payload) => payload['op'] === 'purgeSession')).toBe(false);
  });

  it('后端没分出新对话：从这句分出不跳转，报「分出新对话没成」', async () => {
    const { host, push, workspace } = fakeHost({ forkOk: false });
    stop = startGroups(host);
    push('groups/state', state(BASE));
    openSession('s-a');
    const ws = workspace();
    await expect(ws.fork('s-a', 'm1')).rejects.toThrow(FORK_FAILED);
    expect(shownSessionId(ws.store.getState())).toBe('s-a');
  });

  it('后端没分出新对话：旁问不跳转、不发问题，报「分出新对话没成」', async () => {
    const { host, sent, push, workspace } = fakeHost({ forkOk: false });
    stop = startGroups(host);
    push('groups/state', state(BASE));
    openSession('s-a');
    const ws = workspace();
    await expect(ws.askAside('s-a', '这个怎么办')).rejects.toThrow(FORK_FAILED);
    expect(shownSessionId(ws.store.getState())).toBe('s-a');
    expect(sent.some((payload) => payload['op'] === 'send')).toBe(false);
  });
});

describe('命令面板「恢复正在看的已归档对话」', () => {
  it('只在正看着的对话确实已归档时登记，恢复了就收回', () => {
    const { host, push, commands } = fakeHost();
    stop = startGroups(host);
    push('groups/state', state(BASE));
    openSession('s-a');
    expect(commands.has('groups.restoreCurrent')).toBe(false);
    push('groups/state', state([{ ...BASE[0], archived: true }]));
    expect(commands.has('groups.restoreCurrent')).toBe(true);
    push('groups/state', state(BASE));
    expect(commands.has('groups.restoreCurrent')).toBe(false);
  });

  it('判断：没在看对话、看的对话没归档都不算', () => {
    const data = (archived: boolean, active: string) => ({
      groups: [],
      activeGroupId: 'g-a',
      activeSessionId: active,
      newSessionPending: false,
      sessions: [{ id: 's-a', groupId: 'g-a', title: '', archived, updatedAt: 1 }],
    });
    expect(restoreAvailable(data(true, 's-a') as never)).toBe(true);
    expect(restoreAvailable(data(false, 's-a') as never)).toBe(false);
  });
});

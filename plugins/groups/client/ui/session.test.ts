import { afterEach, describe, expect, it } from 'vitest';
import { shownSessionId, WORKSPACE, type PluginHost, type WorkspaceService } from '@host';
import { openSession, startGroups, switchGroup } from './session';

type Listener = (event: Record<string, unknown>) => void;

/** 假宿主：命令记下来；群后端的状态由测试照后端的样子推回去。 */
function fakeHost() {
  const listeners = new Map<string, Listener[]>();
  const sent: Record<string, unknown>[] = [];
  const services = new Map<string, unknown>();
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
    commands: { register: () => () => undefined },
    navigation: { handle: () => () => undefined },
    log: { error: () => undefined, info: () => undefined, warn: () => undefined },
  } as unknown as PluginHost;
  const push = (type: string, event: Record<string, unknown>) => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  return { host, sent, push, workspace: () => services.get(WORKSPACE.id) as WorkspaceService };
}

const GROUPS = [
  { id: 'g-a', name: '甲群', members: [] },
  { id: 'g-b', name: '乙群', members: [] },
];

function state(activeGroupId: string, sessions: Record<string, unknown>[]) {
  return { type: 'groups/state', state: { groups: GROUPS, activeGroupId, sessions } };
}

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
});

describe('群插件界面：切群时中栏看哪个会话', () => {
  it('在乙群点开的会话不带进甲群；切回乙群回到刚才点开的那条，不是它最近的', async () => {
    const { host, push, workspace } = fakeHost();
    stop = startGroups(host);
    const sessions = [
      { id: 's-a', groupId: 'g-a', title: '甲的会话', updatedAt: 10 },
      { id: 's-b-old', groupId: 'g-b', title: '乙的老会话', updatedAt: 20 },
      { id: 's-b-new', groupId: 'g-b', title: '乙的新会话', updatedAt: 30 },
    ];
    push('groups/state', state('g-b', sessions));
    const store = workspace().store;
    openSession('s-b-old');
    expect(shownSessionId(store.getState())).toBe('s-b-old');

    const toA = switchGroup('g-a');
    push('groups/state', state('g-a', sessions));
    await toA;
    expect(shownSessionId(store.getState())).toBe('s-a');

    const toB = switchGroup('g-b');
    push('groups/state', state('g-b', sessions));
    await toB;
    expect(shownSessionId(store.getState())).toBe('s-b-old');
  });

  it('记着的会话归档了：切回去看那个群最近的会话', async () => {
    const { host, push, workspace } = fakeHost();
    stop = startGroups(host);
    const sessions = [
      { id: 's-a', groupId: 'g-a', title: '甲的会话', updatedAt: 10 },
      { id: 's-b-old', groupId: 'g-b', title: '乙的老会话', updatedAt: 20 },
      { id: 's-b-new', groupId: 'g-b', title: '乙的新会话', updatedAt: 30 },
    ];
    push('groups/state', state('g-b', sessions));
    openSession('s-b-old');
    const toA = switchGroup('g-a');
    push('groups/state', state('g-a', sessions));
    await toA;

    const archived = sessions.map((item) =>
      item.id === 's-b-old' ? { ...item, archived: true } : item,
    );
    push('groups/state', state('g-a', archived));
    const toB = switchGroup('g-b');
    push('groups/state', state('g-b', archived));
    await toB;
    expect(shownSessionId(workspace().store.getState())).toBe('s-b-new');
  });

  it('切回去的会话还没要过消息页：收到群状态后要一次', async () => {
    const { host, sent, push } = fakeHost();
    stop = startGroups(host);
    const sessions = [
      { id: 's-a', groupId: 'g-a', title: '甲的会话', updatedAt: 10 },
      { id: 's-b', groupId: 'g-b', title: '乙的会话', updatedAt: 20 },
    ];
    push('groups/state', state('g-b', sessions));
    const toA = switchGroup('g-a');
    push('groups/state', state('g-a', sessions));
    await toA;
    expect(sent).toContainEqual({ op: 'pageMessages', sessionId: 's-a' });
  });
});

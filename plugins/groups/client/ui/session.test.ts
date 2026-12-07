import { afterEach, describe, expect, it } from 'vitest';
import { shownSessionId, WORKSPACE, type PluginHost, type WorkspaceService } from '@host';
import {
  lastGroupError,
  leaveDeletedGroup,
  manageGroup,
  openSession,
  startGroups,
  switchGroup,
} from './session';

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

describe('群插件界面：切群时中栏看哪个对话', () => {
  it('在乙群点开的对话不带进甲群；切回乙群回到刚才点开的那条，不是它最近的', async () => {
    const { host, push, workspace } = fakeHost();
    stop = startGroups(host);
    const sessions = [
      { id: 's-a', groupId: 'g-a', title: '甲的对话', updatedAt: 10 },
      { id: 's-b-old', groupId: 'g-b', title: '乙的老对话', updatedAt: 20 },
      { id: 's-b-new', groupId: 'g-b', title: '乙的新对话', updatedAt: 30 },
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

  it('记着的对话归档了：切回去看那个群最近的对话', async () => {
    const { host, push, workspace } = fakeHost();
    stop = startGroups(host);
    const sessions = [
      { id: 's-a', groupId: 'g-a', title: '甲的对话', updatedAt: 10 },
      { id: 's-b-old', groupId: 'g-b', title: '乙的老对话', updatedAt: 20 },
      { id: 's-b-new', groupId: 'g-b', title: '乙的新对话', updatedAt: 30 },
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

  it('切回去的对话还没要过消息页：收到群状态后要一次', async () => {
    const { host, sent, push } = fakeHost();
    stop = startGroups(host);
    const sessions = [
      { id: 's-a', groupId: 'g-a', title: '甲的对话', updatedAt: 10 },
      { id: 's-b', groupId: 'g-b', title: '乙的对话', updatedAt: 20 },
    ];
    push('groups/state', state('g-b', sessions));
    const toA = switchGroup('g-a');
    push('groups/state', state('g-a', sessions));
    await toA;
    expect(sent).toContainEqual({ op: 'pageMessages', sessionId: 's-a' });
  });
});

describe('群插件界面：小组设置的三条命令', () => {
  it('改名、移出、删小组照原样发给后端', async () => {
    const { host, sent } = fakeHost();
    stop = startGroups(host);
    await manageGroup({ op: 'updateGroup', groupId: 'g-a', name: '新名字' });
    await manageGroup({ op: 'removeMember', groupId: 'g-a', memberId: 'm-1' });
    await manageGroup({ op: 'deleteGroup', groupId: 'g-a' });
    expect(sent.filter((payload) => payload['op'] !== 'state')).toEqual([
      { op: 'updateGroup', groupId: 'g-a', name: '新名字' },
      { op: 'removeMember', groupId: 'g-a', memberId: 'm-1' },
      { op: 'deleteGroup', groupId: 'g-a' },
    ]);
  });

  it('后端拒了：原因原样记下，同一句话再拒一次编号也往上走；正常状态不清掉它', () => {
    const { host, push } = fakeHost();
    stop = startGroups(host);
    expect(lastGroupError()).toBeNull();
    const busy = { ...state('g-a', []).state, groupError: '群里还有在跑的会话' };
    push('groups/state', { type: 'groups/state', state: busy });
    expect(lastGroupError()).toEqual({ seq: 1, text: '群里还有在跑的会话' });
    push('groups/state', { type: 'groups/state', state: busy });
    expect(lastGroupError()).toEqual({ seq: 2, text: '群里还有在跑的会话' });
    push('groups/state', state('g-a', []));
    expect(lastGroupError()).toEqual({ seq: 2, text: '群里还有在跑的会话' });
  });

  it('删掉当前小组后中栏放下原来那条，回到后端挪好的当前小组最近的对话', () => {
    const { host, push, workspace } = fakeHost();
    stop = startGroups(host);
    const sessions = [
      { id: 's-a', groupId: 'g-a', title: '甲的对话', updatedAt: 10 },
      { id: 's-b', groupId: 'g-b', title: '乙的对话', updatedAt: 20 },
    ];
    push('groups/state', state('g-b', sessions));
    openSession('s-b');
    push('groups/state', {
      type: 'groups/state',
      state: { groups: [GROUPS[0]], activeGroupId: 'g-a', sessions: [sessions[0]] },
    });
    leaveDeletedGroup();
    expect(shownSessionId(workspace().store.getState())).toBe('s-a');
  });
});

describe('群插件界面：往前翻页没要到', () => {
  it('命令没发出去：翻页状态放开，错误交给时间线去说，不悄悄吞掉', async () => {
    const { host, push, workspace } = fakeHost();
    (host.backend as { command: (payload: Record<string, unknown>) => Promise<unknown> }).command =
      (payload) =>
        payload['op'] === 'pageMessages'
          ? Promise.reject(new Error('后端没连上'))
          : Promise.resolve(undefined);
    stop = startGroups(host);
    // 最近一页说还有更早的、游标 c1：照后端的样子推一份带最新页的状态。
    const sessions = [{ id: 's-a', groupId: 'g-a', title: '甲', updatedAt: 1 }];
    push('groups/state', {
      type: 'groups/state',
      state: {
        ...state('g-a', sessions).state,
        sessionId: 's-a',
        page: { messages: [], hasMore: true, nextCursor: 'c1' },
      },
    });
    const store = workspace().store;
    expect(store.getState().timelines['s-a']?.hasMore).toBe(true);
    await expect(workspace().loadOlder('s-a')).rejects.toThrow('后端没连上');
    expect(store.getState().timelines['s-a']?.loadingOlder).toBe(false);
  });
});

describe('群插件界面：发话没成', () => {
  it('提示说人话：后台没连上不贴错误码，消息留在输入框里', async () => {
    const { host, push, workspace } = fakeHost();
    (host.backend as { command: (payload: Record<string, unknown>) => Promise<unknown> }).command =
      (payload) =>
        payload['op'] === 'send'
          ? Promise.reject(
              new Error(
                "Error invoking remote method 'feng:groups-command': AppError: [BASE_DISCONNECTED] 基座连接已关闭，插件命令没发出去。",
              ),
            )
          : Promise.resolve(undefined);
    stop = startGroups(host);
    push('groups/state', state('g-a', [{ id: 's-a', groupId: 'g-a', title: '甲', updatedAt: 1 }]));
    expect(await workspace().send('你好')).toBe(false);
    expect(workspace().store.getState().sendError).toBe(
      '没能发出这条消息：风的后台没连上，稍等一下。消息还在输入框里，再点「发送」试试',
    );
  });
});

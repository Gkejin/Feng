import { afterEach, describe, expect, it } from 'vitest';
import { shownSessionId, WORKSPACE, type PluginHost, type WorkspaceService } from '@host';
import { openSession, startGroups, switchGroup } from './session';
import {
  archiveSessions,
  purgeArchivedSessions,
  restoreSessions,
  startSessionWith,
} from './session-actions';

type Listener = (event: Record<string, unknown>) => void;

/** 假宿主：命令记下来；群后端的状态由测试照后端的样子推回去。 */
function fakeHost() {
  const listeners = new Map<string, Listener[]>();
  const sent: Record<string, unknown>[] = [];
  const services = new Map<string, unknown>();
  const commands = new Map<string, { label: string; keywords?: readonly string[] }>();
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
    commands: {
      register: (id: string, command: { label: string; keywords?: readonly string[] }) => {
        commands.set(id, command);
        return () => commands.delete(id);
      },
    },
    navigation: { handle: () => () => undefined },
    log: { error: () => undefined, info: () => undefined, warn: () => undefined },
  } as unknown as PluginHost;
  const push = (type: string, event: Record<string, unknown>) => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  return {
    host,
    sent,
    push,
    commands,
    workspace: () => services.get(WORKSPACE.id) as WorkspaceService,
  };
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

describe('群插件界面：会话的归档、恢复、永久删除、和产品开新会话', () => {
  const sessions = [
    { id: 's-old', groupId: 'g-a', title: '老的', updatedAt: 10 },
    { id: 's-new', groupId: 'g-b', title: '新的', updatedAt: 30 },
    { id: 's-run', groupId: 'g-a', title: '派出的', updatedAt: 40, origin: 'dispatched' },
    { id: 's-arc', groupId: 'g-a', title: '归档的', updatedAt: 5, archived: true },
    { id: 's-del', groupId: 'g-a', title: '老最近删除', updatedAt: 6, deletedAt: 7 },
  ];
  const ops = (sent: Record<string, unknown>[]) =>
    sent.filter((payload) => payload['op'] !== 'state' && payload['op'] !== 'pageMessages');

  it('命令面板：没有「新建帮手小组」；「小组设置」改叫「会话成员」，旧名留在 keywords 里', () => {
    const { host, commands } = fakeHost();
    stop = startGroups(host);
    expect(commands.has('groups.newGroup')).toBe(false);
    expect(commands.get('groups.openSettings')?.label).toBe('会话成员');
    expect(commands.get('groups.openSettings')?.keywords).toContain('小组设置');
    expect(commands.get('groups.newSession')?.keywords).toContain('新建帮手小组');
  });

  it('归档正看着的那条：发 archiveSessions，中栏换到剩下最近的主会话（派出会话不当落脚处，跨小组也行）', async () => {
    const { host, sent, push, workspace } = fakeHost();
    stop = startGroups(host);
    push('groups/state', state('g-a', sessions));
    openSession('s-old');
    const reopen = await archiveSessions(['s-old']);
    expect(reopen).toBe('s-old');
    expect(ops(sent)[0]).toEqual({ op: 'archiveSessions', sessionIds: ['s-old'] });
    // 换到乙群的那条要先切群
    expect(ops(sent)[1]).toEqual({ op: 'switchGroup', groupId: 'g-b' });
    await Promise.resolve();
    expect(shownSessionId(workspace().store.getState())).toBe('s-new');
  });

  it('归档的不是正看着的：中栏不动，回空串', async () => {
    const { host, push, workspace } = fakeHost();
    stop = startGroups(host);
    push('groups/state', state('g-a', sessions));
    openSession('s-old');
    expect(await archiveSessions(['s-new'])).toBe('');
    expect(shownSessionId(workspace().store.getState())).toBe('s-old');
  });

  it('恢复：已归档的走 restoreSession，老「最近删除」里还没并进归档的走 untrashSession', async () => {
    const { host, sent, push } = fakeHost();
    stop = startGroups(host);
    push('groups/state', state('g-a', sessions));
    await restoreSessions(['s-arc', 's-del', 'nope']);
    expect(ops(sent)).toEqual([
      { op: 'restoreSession', sessionId: 's-arc' },
      { op: 'untrashSession', sessionId: 's-del' },
    ]);
  });

  it('永久删除：已归档的一次走 purgeArchived，老「最近删除」的走 purgeSession', async () => {
    const { host, sent, push } = fakeHost();
    stop = startGroups(host);
    push('groups/state', state('g-a', sessions));
    await purgeArchivedSessions(['s-arc', 's-del']);
    expect(ops(sent)).toEqual([
      { op: 'purgeSession', sessionId: 's-del' },
      { op: 'purgeArchived', sessionIds: ['s-arc'] },
    ]);
  });

  it('点一个产品：newSession 带上 memberId，后端回了这个会话就停到它上面', async () => {
    const { host, sent, push, workspace } = fakeHost();
    stop = startGroups(host);
    push('groups/state', state('g-a', sessions));
    const started = startSessionWith('claude');
    const asked = ops(sent)[0] ?? {};
    expect(asked['op']).toBe('newSession');
    expect(asked['memberId']).toBe('claude');
    const id = String(asked['id']);
    push(
      'groups/state',
      state('g-a', [...sessions, { id, groupId: 'g-a', title: '新对话', updatedAt: 50 }]),
    );
    await started;
    expect(shownSessionId(workspace().store.getState())).toBe(id);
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

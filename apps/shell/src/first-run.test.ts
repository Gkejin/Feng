import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createStateWaiter,
  MAIN_GROUP_NAME,
  readGroupsSnapshot,
  runFirstOpen,
  welcomeText,
  type FirstRunDeps,
  type GroupsSnapshot,
} from './first-run';

const NOW = 1_700_000_000_000;
const BUTLER = 'group-butler';
const SESSION_ID = `session-butler-${NOW.toString(36)}`;
const MESSAGE_ID = `app-health-${NOW.toString(36)}`;

afterEach(() => {
  vi.useRealTimers();
});

function snapshot(overrides: Partial<GroupsSnapshot> = {}): GroupsSnapshot {
  return { groups: [], sessions: [], activeGroupId: '', ...overrides };
}

function createDeps(state: GroupsSnapshot | null) {
  const sent: Record<string, unknown>[] = [];
  const requestGroupsState = vi.fn(() => Promise.resolve(state));
  const runHealthCheck = vi.fn(() => Promise.resolve(undefined));
  const deps: FirstRunDeps = {
    sendGroups: (payload) => {
      sent.push(payload);
      return Promise.resolve(undefined);
    },
    requestGroupsState,
    runHealthCheck,
    now: () => NOW,
  };
  return { deps, sent, requestGroupsState, runHealthCheck };
}

describe('welcomeText', () => {
  it('第一次打开和换电脑各一句', () => {
    expect(welcomeText('first')).toContain('这台电脑上第一次打开');
    expect(welcomeText('new-computer')).toContain('换了一台电脑');
  });
});

describe('runFirstOpen', () => {
  it('同一台电脑再打开：不要群状态、不发命令', async () => {
    const { deps, sent, requestGroupsState, runHealthCheck } = createDeps(null);

    await expect(runFirstOpen('same-computer', true, deps)).resolves.toEqual({
      welcomed: true,
      spoke: false,
    });

    expect(requestGroupsState).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(runHealthCheck).not.toHaveBeenCalled();
  });

  it('拿不到群状态就什么都不做，欢迎标记原样交回', async () => {
    const { deps, sent, runHealthCheck } = createDeps(null);

    await expect(runFirstOpen('first', false, deps)).resolves.toEqual({
      welcomed: false,
      spoke: false,
    });

    expect(sent).toEqual([]);
    expect(runHealthCheck).not.toHaveBeenCalled();
  });

  it('没欢迎过且一个群都没有：建管家群、说第一句、叫体检', async () => {
    const { deps, sent, runHealthCheck } = createDeps(snapshot());

    await expect(runFirstOpen('first', false, deps)).resolves.toEqual({
      welcomed: true,
      spoke: true,
    });

    expect(sent).toHaveLength(3);
    expect(sent[0]).toEqual({
      op: 'createGroup',
      id: BUTLER,
      name: '主助手',
      members: [{ id: 'feng', name: '风', role: '主助手' }],
      roles: ['主助手'],
    });
    expect(sent[1]).toEqual({ op: 'createSession', id: SESSION_ID, groupId: BUTLER });
    expect(sent[2]).toMatchObject({
      op: 'message',
      id: MESSAGE_ID,
      groupId: BUTLER,
      sessionId: SESSION_ID,
      role: 'app',
      memberId: 'app',
      text: welcomeText('first'),
    });
    expect(String(sent[2]?.['id']).startsWith('app-health-')).toBe(true);
    expect(runHealthCheck).toHaveBeenCalledTimes(1);
  });

  it('没欢迎过、群插件已经自动建好「主对话」：欢迎和体检发进主对话，不另建群', async () => {
    const { deps, sent, runHealthCheck } = createDeps(
      snapshot({
        groups: [{ id: 'group-main', name: MAIN_GROUP_NAME }],
        sessions: [{ id: 's-main', groupId: 'group-main', updatedAt: 1, archived: false }],
        activeGroupId: 'group-main',
      }),
    );

    await expect(runFirstOpen('first', false, deps)).resolves.toEqual({
      welcomed: true,
      spoke: true,
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      op: 'message',
      id: MESSAGE_ID,
      groupId: 'group-main',
      sessionId: 's-main',
      role: 'app',
      memberId: 'app',
      text: welcomeText('first'),
    });
    expect(String(sent[0]?.['id']).startsWith('app-health-')).toBe(true);
    expect(runHealthCheck).toHaveBeenCalledTimes(1);
  });

  it('「主对话」里还没有会话：先建一条再说', async () => {
    const { deps, sent } = createDeps(
      snapshot({
        groups: [{ id: 'group-main', name: MAIN_GROUP_NAME }],
        activeGroupId: 'group-main',
      }),
    );

    await runFirstOpen('first', false, deps);

    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual({ op: 'createSession', id: SESSION_ID, groupId: 'group-main' });
    expect(sent[1]).toMatchObject({ op: 'message', groupId: 'group-main', sessionId: SESSION_ID });
  });

  it('没欢迎过但只有用户自己的群（老数据）：不说话，只记作欢迎过', async () => {
    const { deps, sent, runHealthCheck } = createDeps(
      snapshot({ groups: [{ id: 'group-old', name: '旧群' }] }),
    );

    await expect(runFirstOpen('first', false, deps)).resolves.toEqual({
      welcomed: true,
      spoke: false,
    });

    expect(sent).toEqual([]);
    expect(runHealthCheck).not.toHaveBeenCalled();
  });

  it('换电脑：发到管家群最近一条未归档会话', async () => {
    const { deps, sent, runHealthCheck } = createDeps(
      snapshot({
        groups: [{ id: BUTLER, name: '管家' }],
        sessions: [
          { id: 's-old', groupId: BUTLER, updatedAt: 100, archived: false },
          { id: 's-new', groupId: BUTLER, updatedAt: 200, archived: false },
          { id: 's-archived', groupId: BUTLER, updatedAt: 300, archived: true },
          { id: 's-other', groupId: 'group-x', updatedAt: 400, archived: false },
        ],
      }),
    );

    await expect(runFirstOpen('new-computer', true, deps)).resolves.toEqual({
      welcomed: true,
      spoke: true,
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      op: 'message',
      groupId: BUTLER,
      sessionId: 's-new',
      role: 'app',
      memberId: 'app',
      text: welcomeText('new-computer'),
    });
    expect(runHealthCheck).toHaveBeenCalledTimes(1);
  });

  it('换电脑：管家群没有会话就新建一条再说', async () => {
    const { deps, sent } = createDeps(snapshot({ groups: [{ id: BUTLER, name: '管家' }] }));

    await runFirstOpen('new-computer', true, deps);

    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual({ op: 'createSession', id: SESSION_ID, groupId: BUTLER });
    expect(sent[1]).toMatchObject({ op: 'message', sessionId: SESSION_ID });
  });

  it('换电脑：找群先认固定编号，再认名叫「管家」的，再用当前群', async () => {
    const byName = createDeps(
      snapshot({
        groups: [{ id: 'g-name', name: '管家' }],
        sessions: [{ id: 's1', groupId: 'g-name', updatedAt: 1, archived: false }],
        activeGroupId: 'g-active',
      }),
    );
    await runFirstOpen('new-computer', true, byName.deps);
    expect(byName.sent[0]).toMatchObject({ groupId: 'g-name', sessionId: 's1' });

    // 新名「主助手」也认（G3 起首启建的群叫这个）。
    const byNewName = createDeps(
      snapshot({
        groups: [{ id: 'g-new', name: '主助手' }],
        sessions: [{ id: 's3', groupId: 'g-new', updatedAt: 1, archived: false }],
        activeGroupId: 'g-active',
      }),
    );
    await runFirstOpen('new-computer', true, byNewName.deps);
    expect(byNewName.sent[0]).toMatchObject({ groupId: 'g-new', sessionId: 's3' });

    const byActive = createDeps(
      snapshot({
        groups: [{ id: 'g-active', name: '别的群' }],
        sessions: [{ id: 's2', groupId: 'g-active', updatedAt: 5, archived: false }],
        activeGroupId: 'g-active',
      }),
    );
    await runFirstOpen('new-computer', true, byActive.deps);
    expect(byActive.sent[0]).toMatchObject({ groupId: 'g-active', sessionId: 's2' });

    const noGroup = createDeps(snapshot({ groups: [{ id: 'g-x', name: '别的群' }] }));
    await expect(runFirstOpen('new-computer', true, noGroup.deps)).resolves.toEqual({
      welcomed: true,
      spoke: false,
    });
    expect(noGroup.sent).toEqual([]);
  });
});

describe('readGroupsSnapshot', () => {
  it('不是对象或没有 groups 回 null', () => {
    expect(readGroupsSnapshot(null)).toBeNull();
    expect(readGroupsSnapshot('不是对象')).toBeNull();
    expect(readGroupsSnapshot([])).toBeNull();
    expect(readGroupsSnapshot({ sessions: [] })).toBeNull();
  });

  it('id 为空的群和会话滤掉，字段类型不对给默认值', () => {
    expect(
      readGroupsSnapshot({
        groups: [{ id: '', name: '空的' }, { id: 'g1', name: '管家' }, '不是对象'],
        sessions: [
          { id: '', groupId: 'g1', updatedAt: 3, archived: false },
          { id: 's1', groupId: 'g1', updatedAt: '不是数字', archived: '不是布尔' },
        ],
        activeGroupId: 'g1',
      }),
    ).toEqual({
      groups: [{ id: 'g1', name: '管家' }],
      sessions: [{ id: 's1', groupId: 'g1', updatedAt: 0, archived: false }],
      activeGroupId: 'g1',
    });
  });
});

describe('createStateWaiter', () => {
  it('notify 前挂的 next 拿到值', async () => {
    const waiter = createStateWaiter<string>();
    const pending = waiter.next(1000);

    waiter.notify('群状态');

    await expect(pending).resolves.toBe('群状态');
  });

  it('等不到就超时回 null', async () => {
    vi.useFakeTimers();
    const waiter = createStateWaiter<string>();
    const pending = waiter.next(1000);

    await vi.advanceTimersByTimeAsync(1001);

    await expect(pending).resolves.toBeNull();
  });

  it('超时后的 notify 不会再喂给已经过期的等待', async () => {
    vi.useFakeTimers();
    const waiter = createStateWaiter<string>();
    const expired = waiter.next(1000);
    await vi.advanceTimersByTimeAsync(1001);
    await expect(expired).resolves.toBeNull();

    const next = waiter.next(1000);
    waiter.notify('后来的');
    await expect(next).resolves.toBe('后来的');
  });
});

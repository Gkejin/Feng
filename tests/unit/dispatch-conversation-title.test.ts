import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createGroupsStore, openStore } from '../../packages/store/src/index';
import {
  appendMessage,
  createGroup,
  createGroupState,
  createSession,
  DISPATCH_TITLE_MAX,
  dispatchSessionTitle,
  ensureSessionTitles,
  openDispatchSession,
  appendDispatchPrompt,
  renameSession,
} from '../../plugins/groups/state.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

// persist.mjs 没有配套声明，照别的落盘单测的惯例用 URL 动态导入。
const persistUrl = new URL('../../plugins/groups/persist.mjs', import.meta.url).href;
const { createGroupsPersistence } = (await import(persistUrl)) as unknown as {
  createGroupsPersistence: (store: unknown) => {
    restore: (state: unknown) => void;
    sync: (state: unknown) => void;
  };
};

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Rpc = Record<string, unknown>;
const WORKTREE_PATH = fileURLToPath(new URL('../../plugins', import.meta.url));

/** 一个管家小组设成当前小组的群状态。 */
function butlerState() {
  const state = createGroupState(1_000);
  const group = createGroup(state, { name: '管家小组', members: ['feng'] });
  state.activeGroupId = group.id;
  return { state, groupId: group.id };
}

const LONG_TITLE =
  '把任务中心读写性能优化与分组收口一致性这一整组缺陷全部修完并补齐单元测试再开合并请求';

describe('派活新开的对话按任务标题起名', () => {
  it('派活开的对话用任务标题，不是「新对话」，成员回话后也不变', () => {
    const { state, groupId } = butlerState();
    const session = openDispatchSession(state, { sessionId: 'acp-1', taskTitle: '修预览 403' });

    expect(session).toMatchObject({ id: 'acp-1', groupId, title: '修预览 403' });
    expect(session?.fullTitle).toBeUndefined();
    appendMessage(state, { sessionId: 'acp-1', memberId: 'feng', role: 'member', text: '在改了' });
    ensureSessionTitles(state);
    expect(state.sessions.find((item) => item.id === 'acp-1')?.title).toBe('修预览 403');
  });

  it('标题超长截到 30 字加省略号，全名留在 fullTitle 供悬停看', () => {
    const { state } = butlerState();
    const session = openDispatchSession(state, { sessionId: 'acp-2', taskTitle: LONG_TITLE });

    expect(DISPATCH_TITLE_MAX).toBe(30);
    expect(session?.title).toBe(`${[...LONG_TITLE].slice(0, 30).join('')}…`);
    expect(session?.fullTitle).toBe(LONG_TITLE);
    expect(dispatchSessionTitle('第一行\n第二行')).toBe('第一行');
  });

  it('已有的对话（历史、界面建的）不改名；人改过名后全名也跟着去掉', () => {
    const { state } = butlerState();
    const old = createSession(state, { id: 'acp-3' });
    appendMessage(state, { sessionId: 'acp-3', memberId: 'user', role: 'user', text: '旧的话' });

    expect(openDispatchSession(state, { sessionId: 'acp-3', taskTitle: '别改我' })).toBe(old);
    expect(old.title).toBe('旧的话');

    const named = openDispatchSession(state, { sessionId: 'acp-4', taskTitle: LONG_TITLE });
    renameSession(state, 'acp-4', '我自己起的名字');
    expect(named?.title).toBe('我自己起的名字');
    expect(named?.fullTitle).toBeUndefined();
  });

  it('任务全名经群服务的附加状态落盘，重启读回来悬停照样看得到', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dispatch-conversation-title-'));
    dirs.push(dir);
    const path = join(dir, 'settings.db');
    const first = openStore(path, migrationsDir);
    const { state } = butlerState();
    openDispatchSession(state, { sessionId: 'acp-6', taskTitle: LONG_TITLE });
    createGroupsPersistence(createGroupsStore(first)).sync(state);
    first.close();

    const second = openStore(path, migrationsDir);
    try {
      const restored = createGroupState();
      createGroupsPersistence(createGroupsStore(second)).restore(restored);
      const session = restored.sessions.find((item) => item.id === 'acp-6');
      expect(session?.title).toBe(`${[...LONG_TITLE].slice(0, 30).join('')}…`);
      expect(session?.fullTitle).toBe(LONG_TITLE);
    } finally {
      second.close();
    }
  });

  it('用户手动新建的对话照旧叫「新对话」；没有任务标题不开对话', () => {
    const { state } = butlerState();
    createSession(state, { id: 'manual' });
    ensureSessionTitles(state);

    expect(state.sessions.find((item) => item.id === 'manual')?.title).toBe('新对话');
    expect(openDispatchSession(state, { sessionId: 'acp-5', taskTitle: '  ' })).toBeNull();
    expect(state.sessions.some((item) => item.id === 'acp-5')).toBe(false);
  });

  it('派活起会话前给群服务发开对话命令，带上任务标题', async () => {
    const listeners = new Map<string, ((payload: Rpc) => void | Promise<void>)[]>();
    const events: { event: string; payload: Rpc }[] = [];
    const ctx: Rpc = {
      emit(event: string, payload: Rpc): void {
        events.push({ event, payload });
        for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
      },
      on(event: string, handler: (payload: Rpc) => void | Promise<void>): () => void {
        listeners.set(event, [...(listeners.get(event) ?? []), handler]);
        return () => undefined;
      },
      effect(run: () => (() => void) | void): () => void {
        run();
        return () => undefined;
      },
      'settings:service': { all: () => ({ values: {} }) },
      'worktrees:store': {
        list: () => [],
        getById: (id: string) => (id === 'wt-1' ? { id, worktreePath: WORKTREE_PATH } : null),
        getByTask: () => null,
      },
    };
    await applyDispatch(ctx, {
      dataDir: '/data/dispatch',
      pluginDir: '/plugins/dispatch',
      timer: { setInterval: () => ({ dispose: () => undefined }) },
    });
    for (const handler of [...(listeners.get('dispatch/command') ?? [])]) {
      await handler({
        op: 'dispatch',
        taskId: 't-title',
        sessionId: 'acp-title',
        title: '修预览 403',
        text: '把预览修好',
        memberId: 'fake-member',
        worktree: 'wt-1',
      });
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const opened = events.filter(
      (item) => item.event === 'groups/command' && item.payload['op'] === 'openDispatchSession',
    );
    expect(opened).toHaveLength(1);
    expect(opened[0]!.payload).toMatchObject({ sessionId: 'acp-title', taskTitle: '修预览 403' });
    // 先开对话、再起会话：成员回话到的时候对话已经在了。
    const openAt = events.indexOf(opened[0]!);
    const startAt = events.findIndex(
      (item) => item.event === 'acp/command' && item.payload['op'] === 'start',
    );
    expect(startAt).toBeGreaterThan(openAt);
  });
});

describe('派活开的对话里看得到派给成员的原话', () => {
  it('原话记成用户这边的一句，紧挨着重发同一句不记第二遍', () => {
    const { state } = butlerState();
    openDispatchSession(state, { sessionId: 'acp-say', taskTitle: '定时：只回一句' });
    const first = appendDispatchPrompt(state, {
      sessionId: 'acp-say',
      prompt: '只回一句「定时任务跑了」加当前时间',
    });
    expect(first).toMatchObject({ memberId: 'user', role: 'user', sessionId: 'acp-say' });
    expect(first?.text).toBe('只回一句「定时任务跑了」加当前时间');
    expect(
      appendDispatchPrompt(state, {
        sessionId: 'acp-say',
        prompt: '只回一句「定时任务跑了」加当前时间',
      }),
    ).toBeNull();
    appendMessage(state, { sessionId: 'acp-say', memberId: 'feng', role: 'member', text: '跑了' });
    expect(
      appendDispatchPrompt(state, {
        sessionId: 'acp-say',
        prompt: '只回一句「定时任务跑了」加当前时间',
      }),
    ).not.toBeNull();
    // 会话改名也不被原话顶掉：还是任务标题。
    expect(state.sessions.find((item) => item.id === 'acp-say')?.title).toBe('定时：只回一句');
  });

  it('会话不在或话是空的不记', () => {
    const { state } = butlerState();
    expect(appendDispatchPrompt(state, { sessionId: 'nope', prompt: '做点什么' })).toBeNull();
    openDispatchSession(state, { sessionId: 'acp-empty', taskTitle: '空话' });
    expect(appendDispatchPrompt(state, { sessionId: 'acp-empty', prompt: '  ' })).toBeNull();
  });
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUTLER_GROUP_ID,
  cleanModelTitle,
  DEFAULT_SESSION_MEMBER_SETTING_KEY,
  FENG_MODEL_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
  searchSnippet,
  titleCallFor,
} from '@feng/contracts';
import { createGroupsStore, openStore, type Store } from '../../packages/store/src/index';
import { createGroupState } from '../../plugins/groups/state.mjs';
import { migrateSessionModel } from '../../plugins/groups/session-model.mjs';

const persistUrl = new URL('../../plugins/groups/persist.mjs', import.meta.url).href;
const { createGroupsPersistence } = (await import(persistUrl)) as unknown as {
  createGroupsPersistence: (store: unknown) => { restore: (state: unknown) => void };
};

/**
 * G3 会话模型：老数据升级一条不丢（会话数、消息数、归档、标题、来路、成员），
 * 新建会话接默认成员、派出会话记派出方、模型起标题、搜索带前后文、永久删除只在归档里做。
 */
const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const dirs: string[] = [];
const opened: Store[] = [];
afterEach(() => {
  for (const store of opened.splice(0)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'session-model-'));
  dirs.push(dir);
  return join(dir, 'settings.db');
}

type Payload = Record<string, unknown>;

function session(id: string, groupId: string, title: string, extra: Payload = {}) {
  return {
    id,
    groupId,
    title,
    titleSource: 'first-message' as const,
    archived: false,
    createdAt: 1000,
    updatedAt: 2000,
    ...extra,
  };
}

function message(id: string, sessionId: string, groupId: string, memberId: string, text: string) {
  return {
    id,
    sessionId,
    groupId,
    text,
    memberId,
    role: memberId === 'user' ? 'user' : 'message',
    at: 1000 + Number(id.replace(/\D/gu, '')),
    seq: Number(id.replace(/\D/gu, '')),
    extra: {},
  };
}

/** 升级前的老库：首启建的「管家」群、用户自己的群、最近删除里的、归档的、侧边的、派活开的。 */
function seedOldStore(path: string): void {
  const store = openStore(path, migrationsDir);
  const groups = createGroupsStore(store);
  try {
    groups.putGroup({
      id: BUTLER_GROUP_ID,
      name: '管家',
      roles: ['管家'],
      roster: [{ id: 'feng', name: '风', role: '管家' }],
      createdAt: 1,
      updatedAt: 1,
    });
    groups.putGroup({
      id: 'g-work',
      name: '文档站重构',
      roles: ['主脑', '执行成员'],
      roster: [{ id: 'claude' }, { id: 'codex' }, { id: 'gone' }],
      createdAt: 1,
      updatedAt: 1,
    });
    groups.putExtra('removedMembers', 'g-work', { members: ['gone'] });
    groups.putSession(session('s-butler', BUTLER_GROUP_ID, '你好'));
    groups.putSession(session('s-main', 'g-work', '改一下首页'));
    groups.putSession(session('s-trash', 'g-work', '删掉的', { deletedAt: 5000 }));
    groups.putSession(
      session('s-archived', 'g-work', '归档的', { archived: true, archivedAt: 4000 }),
    );
    groups.putSession(session('s-side', 'g-work', '旁问', { sourceSessionId: 's-main' }));
    groups.putExtra('sessionKind', 's-side', { kind: 'side' });
    groups.putSession(
      session('s-dispatch', 'g-work', '派活：整理目录', { titleSource: 'app-generated' }),
    );
    groups.putMessage(message('m1', 's-butler', BUTLER_GROUP_ID, 'user', '你好'));
    groups.putMessage(message('m2', 's-butler', BUTLER_GROUP_ID, 'feng', '在'));
    groups.putMessage(message('m3', 's-main', 'g-work', 'user', '改一下首页'));
    groups.putMessage(message('m4', 's-main', 'g-work', 'claude', '改好了'));
    groups.putMessage(message('m5', 's-main', 'g-work', 'helper', '我也看了'));
    groups.putMessage(message('m6', 's-trash', 'g-work', 'user', '删掉的'));
    groups.putMessage(message('m7', 's-archived', 'g-work', 'user', '归档的'));
    groups.putMessage(message('m8', 's-side', 'g-work', 'user', '旁问'));
    groups.putMessage(message('m9', 's-dispatch', 'g-work', 'codex', '目录整理完了'));
  } finally {
    store.close();
  }
}

function restore(path: string) {
  const store = openStore(path, migrationsDir);
  opened.push(store);
  const groupsStore = createGroupsStore(store);
  const state = createGroupState();
  createGroupsPersistence(groupsStore).restore(state);
  return { state, groupsStore };
}

describe('老数据升级成会话模型', () => {
  it('会话数、消息数、标题一条不少；最近删除进归档；首启群和角色换新名；库里也写回', () => {
    const path = tempDb();
    seedOldStore(path);
    const { state, groupsStore } = restore(path);

    expect(state.sessions).toHaveLength(6);
    expect(state.messages).toHaveLength(9);
    const byId = new Map(state.sessions.map((item) => [item.id, item as unknown as Payload]));
    expect([...byId.values()].map((item) => item['title']).sort()).toEqual(
      ['你好', '改一下首页', '删掉的', '归档的', '旁问', '派活：整理目录'].sort(),
    );

    // 最近删除整批挪进归档：归档时刻取删除时刻，不再挂 deletedAt，不会被 7 天清掉。
    expect(byId.get('s-trash')).toMatchObject({ archived: true, archivedAt: 5000 });
    expect(byId.get('s-trash')).not.toHaveProperty('deletedAt');
    expect(byId.get('s-archived')).toMatchObject({ archived: true, archivedAt: 4000 });

    // 来路：有人说话的是主会话，侧边的认成 side，没人说话只有成员回的是派出去的。
    expect(byId.get('s-main')?.['origin']).toBe('main');
    expect(byId.get('s-side')?.['origin']).toBe('side');
    expect(byId.get('s-dispatch')?.['origin']).toBe('dispatched');

    // 成员：小组名单（去掉移出的）并上说过话的；记下原小组名。老会话不补主成员，路由照旧。
    expect(byId.get('s-main')?.['members']).toEqual(['claude', 'codex', 'helper']);
    expect(byId.get('s-main')?.['legacyGroupName']).toBe('文档站重构');
    expect(byId.get('s-main')).not.toHaveProperty('primaryMemberId');

    // 「管家」这个名字退出数据：首启群改叫主会话，角色并进主助手。
    const butler = state.groups.find((group) => group.id === BUTLER_GROUP_ID);
    expect(butler?.name).toBe('主助手');
    expect(butler?.roles).toEqual(['主助手']);
    expect(byId.get('s-butler')?.['legacyGroupName']).toBe('主助手');

    const stored = groupsStore.load();
    expect(stored.sessions).toHaveLength(6);
    expect(stored.messages).toHaveLength(9);
    expect(stored.sessions.find((item) => item.id === 's-trash')).toMatchObject({
      archived: true,
      archivedAt: 5000,
      deletedAt: null,
    });
    expect(stored.groups.find((item) => item.id === BUTLER_GROUP_ID)).toMatchObject({
      name: '主助手',
      roles: ['主助手'],
    });
    expect(JSON.stringify(stored)).not.toContain('管家');
    expect(stored.extras.filter((item) => item.kind === 'sessionModel')).toHaveLength(6);
  });

  it('升级可以反复跑：第二次打开读回的字段一样，迁移不再改任何会话', () => {
    const path = tempDb();
    seedOldStore(path);
    const first = restore(path);
    const before = structuredClone(first.state.sessions);
    for (const store of opened.splice(0)) store.close();

    const second = restore(path);
    expect(second.state.sessions).toEqual(before);
    expect(migrateSessionModel(second.state)).toEqual([]);
  });

  it('运行中补字段不动「最近删除」：老界面的删除、恢复照旧', () => {
    const state = createGroupState();
    state.groups.push({
      id: 'g',
      name: '群',
      members: ['claude'],
      roster: [{ id: 'claude', name: 'Claude Code', status: 'idle', worktreeId: '' }],
      roles: [],
      createdAt: 1,
    });
    state.sessions.push({ ...session('s', 'g', '会话'), deletedAt: 10 });
    migrateSessionModel(state, { moveTrash: false });
    expect(state.sessions[0]).toMatchObject({ deletedAt: 10, archived: false, origin: 'main' });
  });
});

/** 带真库或不带的群服务；askHost 可注入假模型。 */
async function startGroups(
  options: {
    path?: string;
    values?: Payload;
    askHost?: (op: string, args: Payload) => Promise<unknown>;
  } = {},
) {
  const listeners = new Map<string, Set<(payload: Payload) => unknown>>();
  const sent: { event: string; payload: Payload }[] = [];
  const services: Record<string, unknown> = {
    'settings:service': { all: () => ({ values: options.values ?? {} }) },
  };
  if (options.path !== undefined) {
    const store = openStore(options.path, migrationsDir);
    opened.push(store);
    services['groups:store'] = createGroupsStore(store);
  }
  const ctx = {
    ...services,
    reflect: {
      get(name: string) {
        if (name in services) return services[name];
        throw new Error(`no service ${name}`);
      },
    },
    on(event: string, listener: (payload: Payload) => unknown) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => void set.delete(listener);
    },
    emit(event: string, payload: Payload) {
      sent.push({ event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) void listener(payload);
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  const plugin = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
    default: (context: unknown, resources: Record<string, unknown>) => Promise<unknown>;
  };
  await plugin.default(ctx, options.askHost === undefined ? {} : { askHost: options.askHost });
  ctx.emit('member-registry/state', {
    members: [
      { id: 'feng', label: '风' },
      { id: 'claude', label: 'Claude Code' },
    ],
  });
  const lastState = () =>
    sent.filter((entry) => entry.event === 'groups/state').at(-1)?.payload['state'] as
      { sessions: Payload[]; hits?: Payload[]; activeGroupId: string } | undefined;
  return {
    sent,
    command(payload: Payload): void {
      ctx.emit('groups/command', payload);
    },
    emit(event: string, payload: Payload): void {
      ctx.emit(event, payload);
    },
    prompts(): Payload[] {
      return sent
        .filter((entry) => entry.event === 'acp/command' && entry.payload['op'] === 'prompt')
        .map((entry) => entry.payload);
    },
    lastState,
    session(id: string): Payload | undefined {
      return lastState()?.sessions.find((item) => item['id'] === id);
    },
  };
}

type Harness = Awaited<ReturnType<typeof startGroups>>;

function finishRound(h: Harness, conversationId: string, memberId: string, text: string): void {
  const prompt = h.prompts().at(-1) ?? {};
  h.emit('member/update', {
    memberId,
    sessionId: prompt['sessionId'],
    conversationId,
    round: 1,
    text,
  });
  h.emit('member/attention', {
    memberId,
    sessionId: prompt['sessionId'],
    conversationId,
    round: 1,
    reason: 'completed',
    title: '成员已完成',
    body: '',
    taskComplete: true,
  });
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('新建会话和派出会话', () => {
  it('新建直接开一个会话交给设置里的默认成员；不点名说话就发给它', async () => {
    const h = await startGroups({ values: { [DEFAULT_SESSION_MEMBER_SETTING_KEY]: 'claude' } });
    h.command({ op: 'newSession', id: 'n1' });
    expect(h.session('n1')).toMatchObject({
      origin: 'main',
      members: ['claude'],
      primaryMemberId: 'claude',
    });
    h.command({ op: 'send', sessionId: 'n1', text: '帮我看看' });
    expect(h.prompts().at(-1)?.['memberId']).toBe('claude');
  });

  it('没设默认成员就接风；也可以新建时直接点一位', async () => {
    const h = await startGroups();
    h.command({ op: 'newSession', id: 'n1' });
    expect(h.session('n1')?.['primaryMemberId']).toBe('feng');
    h.command({ op: 'newSession', id: 'n2', memberId: 'claude' });
    expect(h.session('n2')?.['primaryMemberId']).toBe('claude');
  });

  it('派活开的会话记成派出会话：执行成员、所属主会话和派出方', async () => {
    const h = await startGroups();
    h.command({ op: 'newSession', id: 'main', memberId: 'feng' });
    h.command({
      op: 'openDispatchSession',
      sessionId: 'd1',
      taskTitle: '整理目录',
      memberId: 'claude',
      mainSessionId: 'main',
    });
    h.command({ op: 'state', sessionId: 'd1' });
    expect(h.session('d1')).toMatchObject({
      origin: 'dispatched',
      mainSessionId: 'main',
      dispatchedBy: 'feng',
      members: ['claude'],
      primaryMemberId: 'claude',
    });
  });

  it('换成员接手新开的会话也是派出会话，执行者记成接手的成员，不退成小组第一位', async () => {
    const h = await startGroups();
    h.command({ op: 'newSession', id: 'main', memberId: 'feng' });
    h.command({
      op: 'handoff',
      sessionId: 'h1',
      memberId: 'claude',
      taskTitle: '整理目录',
      text: '前情提要',
    });
    h.command({ op: 'state', sessionId: 'h1' });
    expect(h.session('h1')).toMatchObject({
      origin: 'dispatched',
      members: ['claude'],
      primaryMemberId: 'claude',
    });
  });
});

describe('模型起标题', () => {
  const values = {
    [MODEL_SERVICES_SETTING_KEY]: JSON.stringify([
      {
        id: 'svc',
        type: 'openai-compatible',
        baseUrl: 'https://example.invalid/v1',
        models: ['m1'],
        secretRef: 0,
        enabled: true,
      },
    ]),
    [FENG_MODEL_SETTING_KEY]: 'svc/m1',
  };

  it('第一轮回完用风的模型总结标题，只试一次；首句截的临时名先顶着', async () => {
    const calls: Payload[] = [];
    const h = await startGroups({
      values,
      askHost: (op, args) => {
        calls.push({ op, ...args });
        return Promise.resolve({
          ok: true,
          status: 200,
          body: { choices: [{ message: { content: '「首页改版」' } }] },
        });
      },
    });
    h.command({ op: 'newSession', id: 'n1', memberId: 'claude' });
    h.command({ op: 'send', sessionId: 'n1', text: '把首页的大图换掉，按钮挪到右边' });
    expect(h.session('n1')?.['title']).toBe('把首页的大图换掉，按钮挪到右边');
    finishRound(h, 'n1', 'claude', '好的，已经换了');
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      op: 'modelServicesCall',
      serviceId: 'svc',
      path: '/chat/completions',
    });
    expect(h.session('n1')).toMatchObject({ title: '首页改版', titleSource: 'model-summary' });

    // 第二轮不再起名。
    h.command({ op: 'send', sessionId: 'n1', text: '再改一下颜色' });
    finishRound(h, 'n1', 'claude', '改了');
    await flush();
    expect(calls).toHaveLength(1);
  });

  it('模型没配或调用失败：留临时名，不报错', async () => {
    const h = await startGroups({
      values,
      askHost: () => Promise.resolve({ ok: false, reason: '连不上' }),
    });
    h.command({ op: 'newSession', id: 'n1', memberId: 'claude' });
    h.command({ op: 'send', sessionId: 'n1', text: '查一下日志' });
    finishRound(h, 'n1', 'claude', '查了');
    await flush();
    expect(h.session('n1')).toMatchObject({ title: '查一下日志', titleSource: 'first-message' });
  });

  it('标题收拾：去引号、去「标题：」、去句末标点，最多 20 字；Anthropic 走 /messages', () => {
    expect(cleanModelTitle('标题：“首页改版。”')).toBe('首页改版');
    expect(cleanModelTitle('<think>想想</think>\n周报整理')).toBe('周报整理');
    expect([...cleanModelTitle('一'.repeat(40))]).toHaveLength(20);
    const call = titleCallFor('anthropic', 'claude-x', '问', '答');
    expect(call.path).toBe('/messages');
    expect(call.body['system']).toEqual(expect.any(String));
  });
});

describe('搜索和永久删除', () => {
  it('搜索命中带前后文、高亮位置、第几条和在不在归档里', async () => {
    const h = await startGroups();
    h.command({ op: 'newSession', id: 'n1', memberId: 'claude' });
    h.command({ op: 'send', sessionId: 'n1', text: '先说别的' });
    h.command({ op: 'send', sessionId: 'n1', text: '这次要改登录页的验证码逻辑。别的不动' });
    h.command({ op: 'searchSessions', keyword: '验证码' });
    const hits = h.lastState()?.hits ?? [];
    expect(hits).toHaveLength(1);
    const hit = hits[0] as { snippet: string; matchStart: number; matchEnd: number };
    expect(hit).toMatchObject({ sessionId: 'n1', position: 2, archived: false });
    expect(hit.snippet.slice(hit.matchStart, hit.matchEnd)).toBe('验证码');
    expect(searchSnippet('abc', 'x')).toBeNull();
  });

  it('永久删除只在归档里做：没归档的删不掉，归档后能删', async () => {
    const h = await startGroups();
    h.command({ op: 'newSession', id: 'n1', memberId: 'claude' });
    h.command({ op: 'send', sessionId: 'n1', text: '要留着的话' });
    finishRound(h, 'n1', 'claude', '好');
    h.command({ op: 'purgeArchived', sessionIds: ['n1'] });
    h.command({ op: 'purgeSession', sessionId: 'n1' });
    h.command({ op: 'state', sessionId: 'n1' });
    expect(h.session('n1')).toBeDefined();

    h.command({ op: 'archiveSessions', sessionIds: ['n1'] });
    expect(h.session('n1')).toMatchObject({ archived: true });
    h.command({ op: 'purgeArchived', sessionIds: ['n1'] });
    h.command({ op: 'state' });
    expect(h.session('n1')).toBeUndefined();
  });
});

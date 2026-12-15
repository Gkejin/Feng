import { describe, expect, it } from 'vitest';

const {
  PAGE_SIZE,
  ROLE_TABLE,
  appendMessage,
  archiveSession,
  avatarView,
  deleteSession,
  expiredTrash,
  trashSession,
  untrashSession,
  createGroup,
  createGroupState,
  createSession,
  listMessages,
  markInboxRead,
  openPreview,
  pageMessages,
  previewView,
  recordCompaction,
  recordUsage,
  renameSession,
  restoreSession,
  searchSessions,
  setGroupRoles,
  switchGroup,
  uploadAvatar,
  upsertInbox,
  usageView,
  viewInbox,
} = await import('../../plugins/groups/state.mjs');

const groupsServerPromise = import('../../plugins/groups/server/index.mjs');

type GroupsEventListener = (payload: Record<string, unknown>) => void;

interface GroupsServerContext {
  on(event: string, listener: GroupsEventListener): () => void;
  emit(event: string, payload: Record<string, unknown>): void;
  effect(callback: () => (() => void) | void): () => void;
}

function createGroupsServerHarness() {
  const listeners = new Map<string, Set<GroupsEventListener>>();
  const states: Record<string, unknown>[] = [];
  const ctx: GroupsServerContext = {
    on(event, listener) {
      const current = listeners.get(event) ?? new Set<GroupsEventListener>();
      current.add(listener);
      listeners.set(event, current);
      return () => {
        current.delete(listener);
      };
    },
    emit(event, payload) {
      if (event === 'groups/state') {
        states.push(payload);
      }
      for (const listener of [...(listeners.get(event) ?? [])]) {
        listener(payload);
      }
    },
    effect(callback) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  return {
    ctx,
    states,
    dispatch: (event: string, payload: Record<string, unknown>) => {
      ctx.emit(event, payload);
    },
  };
}

function sessionsOf(states: readonly Record<string, unknown>[]): unknown[] {
  const latest = states.at(-1) as unknown as { state?: { sessions?: unknown[] } } | undefined;
  return latest?.state?.sessions ?? [];
}

function seededState() {
  const state = createGroupState();
  createGroup(state, { id: 'g-a', name: '甲群' });
  createGroup(state, { id: 'g-b', name: '乙群' });
  return state;
}

describe('M8 群、角色表与消息时间线', () => {
  // 群设置对话框已拿掉角色勾选；这里只钉住存量数据仍读写的 setRoles 接口，不迁旧群。
  it('建两个群来回切，设角色接口照旧可用且互不串味（存量数据不迁）', () => {
    const state = seededState();
    expect(state.groups).toHaveLength(2);
    expect(state.activeGroupId).toBe('g-a');
    switchGroup(state, 'g-b');
    expect(state.activeGroupId).toBe('g-b');
    switchGroup(state, 'g-a');
    expect(state.activeGroupId).toBe('g-a');
    expect(ROLE_TABLE).toContain('主助手');
    setGroupRoles(state, 'g-a', ['主助手', '审阅成员']);
    expect(state.groups[0]?.roles).toEqual(['主助手', '审阅成员']);
    expect(state.groups[1]?.roles).toEqual(['主助手', '执行成员']);
  });

  it('member/update 没有 sessionId 和正文时不建会话', async () => {
    const serverModule = (await groupsServerPromise) as unknown as {
      default: (
        this: void,
        ctx: GroupsServerContext,
        resources: Record<string, unknown>,
      ) => Promise<void>;
    };
    const { ctx, states, dispatch } = createGroupsServerHarness();
    const applyGroupsServer = (context: GroupsServerContext, resources: Record<string, unknown>) =>
      serverModule.default(context, resources);
    await applyGroupsServer(ctx, {});

    dispatch('groups/command', { op: 'createSession', id: 's-existing', appTitle: '已有会话' });
    expect(sessionsOf(states)).toHaveLength(1);
    const stateEventsBefore = states.length;

    dispatch('member/update', {
      type: 'member/update',
      pluginId: 'member-marvis',
      memberId: 'marvis',
      kind: 'register',
      label: 'Marvis',
    });

    expect(states).toHaveLength(stateEventsBefore);
    expect(sessionsOf(states)).toHaveLength(1);
  });

  it('消息按时间排序，游标分页取最近 30 条并带摘要', () => {
    const state = seededState();
    const session = createSession(state, { id: 's-msg', appTitle: '时间线' });
    for (let i = 0; i < 35; i += 1) {
      appendMessage(state, {
        id: `m-${i}`,
        sessionId: session.id,
        text: `第 ${i} 条`,
        at: 1000 - i,
        seq: i,
      });
    }
    const all = listMessages(state, { sessionId: session.id });
    expect(all[0]?.text).toBe('第 34 条');
    expect(all.at(-1)?.text).toBe('第 0 条');

    const first = pageMessages(state, { sessionId: session.id });
    expect(first.cursor).toBe('');
    expect(first.messages).toHaveLength(PAGE_SIZE);
    expect(first.summary).toMatchObject({ count: 30, total: 35 });
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).not.toBeNull();

    const second = pageMessages(state, { sessionId: session.id, cursor: first.nextCursor });
    expect(second.cursor).toBe(first.nextCursor);
    expect(second.messages).toHaveLength(5);
    expect(second.hasMore).toBe(false);
    expect(second.summary.count).toBe(5);
  });

  it('三个会话自动标题非空且不读成员 title，可改名、搜到、归档后恢复', () => {
    const state = seededState();
    for (const [id, text] of [
      ['s-1', '第一个会话正文首句'],
      ['s-2', '第二个会话正文首句'],
      ['s-3', '第三个会话正文首句'],
    ]) {
      const session = createSession(state, {
        id,
        text,
        title: '成员给的假标题不能用',
        memberTitle: '成员给的假标题也不能用',
      });
      expect(session.title).toBe(text);
      expect(session.title).not.toContain('成员给的');
    }
    expect(state.sessions.every((session) => session.title.trim() !== '')).toBe(true);
    renameSession(state, 's-2', '账单核对');
    expect(searchSessions(state, '账单核对').map((session) => session.id)).toEqual(['s-2']);
    expect(archiveSession(state, 's-2')?.archived).toBe(true);
    expect(searchSessions(state, '账单核对').map((session) => session.id)).toEqual(['s-2']);
    expect(restoreSession(state, 's-2')?.archived).toBe(false);
  });

  it('删会话连消息、通知、草稿一起删；成员还在回话时不删', () => {
    const state = seededState();
    createSession(state, { id: 's-del', text: '要删的会话' });
    createSession(state, { id: 's-keep', text: '留着的会话' });
    appendMessage(state, {
      sessionId: 's-del',
      text: '要删的消息',
      memberId: 'user',
      role: 'user',
    });
    appendMessage(state, {
      sessionId: 's-keep',
      text: '留着的消息',
      memberId: 'user',
      role: 'user',
    });
    state.running = new Map([['s-keep', new Map([['fake-member', 1]])]]);
    expect(deleteSession(state, 's-keep')).toBeNull();
    expect(deleteSession(state, 's-del')?.id).toBe('s-del');
    expect(state.sessions.map((session) => session.id)).not.toContain('s-del');
    expect(state.messages.some((message) => message.sessionId === 's-del')).toBe(false);
    expect(state.messages.some((message) => message.sessionId === 's-keep')).toBe(true);
    expect(deleteSession(state, 's-none')).toBeNull();
  });

  it('删会话先进最近删除：搜不到、能恢复，放满 7 天才算到期', () => {
    const state = seededState();
    createSession(state, { id: 's-t', text: '账单核对' });
    expect(trashSession(state, 's-t', 1_000)?.deletedAt).toBe(1_000);
    expect(searchSessions(state, '账单核对')).toEqual([]);
    expect(expiredTrash(state, 1_000 + 6 * 86_400_000)).toEqual([]);
    expect(expiredTrash(state, 1_000 + 7 * 86_400_000)).toEqual(['s-t']);
    expect(untrashSession(state, 's-t')?.deletedAt).toBeUndefined();
    expect(searchSessions(state, '账单核对').map((s) => s.id)).toEqual(['s-t']);
  });

  it('S24：改名截到 40 字、归档记时刻、按标题搜大小写不敏感', () => {
    const state = seededState();
    createSession(state, { id: 's-long', appTitle: '短名' });
    const longName = '字'.repeat(60);
    expect(renameSession(state, 's-long', longName)?.title).toBe('字'.repeat(40));
    expect(renameSession(state, 's-long', '')).toBeNull();

    createSession(state, { id: 's-en', appTitle: 'Routing Guide' });
    expect(searchSessions(state, 'routing').map((session) => session.id)).toContain('s-en');

    const archived = archiveSession(state, 's-en');
    expect(archived?.archived).toBe(true);
    expect(typeof archived?.archivedAt).toBe('number');
    expect(searchSessions(state, 'routing').map((session) => session.id)).toContain('s-en');
  });

  it('活动通知接 attention，标已读后消失；用量与压缩数字不是 0', () => {
    const state = seededState();
    const session = createSession(state, { id: 's-inbox', appTitle: '通知' });
    const first = upsertInbox(state, {
      sessionId: session.id,
      memberId: 'fake-a',
      kind: 'running',
      reason: 'completed',
      message: '假成员完成',
    });
    upsertInbox(state, {
      sessionId: session.id,
      memberId: 'fake-b',
      kind: 'waiting_reply',
      reason: 'waiting_approval',
      message: '等批准',
    });
    expect(viewInbox(state)).toHaveLength(2);
    const firstId = (first as { id?: unknown }).id;
    if (typeof firstId !== 'string') {
      throw new Error('通知条目没有编号');
    }
    expect(markInboxRead(state, [firstId])).toBe(1);
    expect(viewInbox(state).map((item) => item['memberId'])).toEqual(['fake-b']);
    markInboxRead(state);
    expect(viewInbox(state)).toHaveLength(0);

    recordUsage(state, { memberId: 'fake-a', used: 1234, size: 5678, cost: 0.25 });
    recordCompaction(state, {
      id: 'compact-1',
      sessionId: session.id,
      status: 'completed',
      summary: '压缩摘要',
    });
    const usage = usageView(state);
    expect(usage['byMember']).toMatchObject({ 'fake-a': { used: 1234, size: 5678, cost: 0.25 } });
    expect(usage['context']).toMatchObject([{ id: 'compact-1', summary: '压缩摘要' }]);
  });

  it('用量：没报 token 数记「没报」不拿 0 充数，估算和币种照成员报的留下', () => {
    const state = seededState();
    recordUsage(state, {
      memberId: 'real',
      used: null,
      size: null,
      cost: 1.5,
      currency: 'USD',
      tokenReported: false,
    });
    recordUsage(state, { memberId: 'guess', used: 100, size: 1000, estimated: true });
    const byMember = usageView(state)['byMember'] as Record<string, Record<string, unknown>>;
    expect(byMember['real']).toMatchObject({
      used: null,
      size: null,
      cost: 1.5,
      currency: 'USD',
      tokenReported: false,
    });
    expect(byMember['guess']).toMatchObject({
      used: 100,
      size: 1000,
      estimated: true,
      tokenReported: true,
    });
  });

  it('连开三个预览仍是同一个实例', () => {
    const state = seededState();
    const first = openPreview(state, { type: 'html', reference: 'a.html' });
    const second = openPreview(state, { type: 'pdf', reference: 'b.pdf' });
    const third = openPreview(state, { type: 'image', reference: 'c.png' });
    expect(first['instanceId']).toBe(second['instanceId']);
    expect(second['instanceId']).toBe(third['instanceId']);
    expect(previewView(state)['opens']).toBe(3);
    expect(previewView(state)['sources']).toHaveLength(3);
  });
});

describe('M8 头像存储与读取接口', () => {
  it('上传后接口读到头像引用', () => {
    const state = seededState();
    const result = uploadAvatar(state, {
      kind: 'group',
      id: 'g-a',
      name: '甲群头像',
      mimeType: 'image/png',
      reference: 'group-g-a-1.png',
      bytes: new Uint8Array([1, 2, 3, 4]),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.error);
    }
    expect(result.avatar).toMatchObject({
      kind: 'group',
      id: 'g-a',
      reference: 'group-g-a-1.png',
      bytes: 4,
    });
    expect(avatarView(state, 'group', 'g-a')).toMatchObject({
      source: 'uploaded',
      avatar: { reference: 'group-g-a-1.png' },
    });
  });

  it('没上传时返回「用默认图标」并带图标名', () => {
    const state = seededState();
    for (const kind of ['guardian', 'official', 'custom-member', 'group']) {
      const view = avatarView(state, kind, `id-${kind}`) as {
        source?: unknown;
        icon?: unknown;
      };
      expect(view.source).toBe('default');
      expect(typeof view.icon).toBe('string');
    }
  });

  it('空内容、错类型和非法编号不上传', () => {
    const state = seededState();
    expect(
      uploadAvatar(state, {
        kind: 'group',
        id: 'g-a',
        mimeType: 'image/png',
        bytes: new Uint8Array(),
      }).ok,
    ).toBe(false);
    expect(
      uploadAvatar(state, {
        kind: 'group',
        id: 'g-a',
        mimeType: 'text/plain',
        reference: 'bad.txt',
        bytes: new Uint8Array([1]),
      }).ok,
    ).toBe(false);
    expect(
      uploadAvatar(state, {
        kind: 'group',
        id: '../escape',
        mimeType: 'image/png',
        reference: 'bad.png',
        bytes: new Uint8Array([1]),
      }).ok,
    ).toBe(false);
  });
});

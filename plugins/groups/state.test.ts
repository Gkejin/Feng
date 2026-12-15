/** 群服务后台：第一次打开自动建「主对话」的三条规则。 */
import { describe, expect, it } from 'vitest';
import {
  appendMessage,
  createDefaultGroup,
  createGroup,
  createGroupState,
  createSession,
  DEFAULT_GROUP_NAME,
  deleteSession,
  deleteSessions,
  MESSAGE_TEXT_LIMIT,
  openPreview,
  sideQuestion,
} from './state.mjs';

/** 注册表报的名单只有编号和显示名：管家是「风」。 */
const MEMBERS = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'feng', label: '风' },
];

describe('第一次打开自动建主对话', () => {
  it('空库第一次收到名单：建「主对话」，只放管家，并有一个当前会话', () => {
    const state = createGroupState(1);
    const created = createDefaultGroup(state, MEMBERS);
    if (created === null) {
      throw new Error('空库收到名单应该建出主对话');
    }
    expect(created.group.name).toBe(DEFAULT_GROUP_NAME);
    expect(created.group.members).toEqual(['feng']);
    expect(created.group.roles).toEqual(['管家', '执行成员']);
    expect(state.activeGroupId).toBe(created.group.id);
    expect(state.sessions.map((session) => session.id)).toEqual([created.session.id]);
    expect(created.session.groupId).toBe(created.group.id);
  });

  it('已经有群就不再建', () => {
    const state = createGroupState(1);
    const group = createGroup(state, { name: '甲群', members: ['claude'] });
    expect(createDefaultGroup(state, MEMBERS)).toBeNull();
    expect(state.groups.map((item) => item.id)).toEqual([group.id]);
  });

  it('建过一次后群被删光，再收到名单也不建', () => {
    const state = createGroupState(1);
    createDefaultGroup(state, MEMBERS);
    state.groups = [];
    state.sessions = [];
    expect(createDefaultGroup(state, MEMBERS)).toBeNull();
    expect(state.groups).toHaveLength(0);
  });
});

describe('同一个编号只建一个群', () => {
  it('编号已存在：报错返回，不建第二个，原来的群不动', () => {
    const state = createGroupState(1);
    createGroup(state, { id: 'g-dup', name: '甲群', members: ['claude'] });

    const result = createGroup(state, { id: 'g-dup', name: '乙群', members: ['feng'] });

    expect(result).toEqual({ ok: false, error: 'group-id-exists' });
    expect(state.groups.map((item) => item.id)).toEqual(['g-dup']);
    expect(state.groups[0]?.name).toBe('甲群');
    expect(state.groups[0]?.members).toEqual(['claude']);
  });

  it('换一个编号照常建，当前群指针不动', () => {
    const state = createGroupState(1);
    createGroup(state, { id: 'g-a', name: '甲群', members: [] });
    createGroup(state, { id: 'g-b', name: '乙群', members: [] });
    expect(state.groups.map((item) => item.id)).toEqual(['g-a', 'g-b']);
    expect(state.activeGroupId).toBe('g-a');
  });
});

describe('删会话连它的临时状态一起清', () => {
  it('侧边提问和预览来源里都不再留这个会话的东西，别的会话不动', () => {
    const state = createGroupState(1);
    createGroup(state, { name: '甲群', members: ['claude'] });
    createSession(state, { id: 's-a' });
    createSession(state, { id: 's-b' });
    sideQuestion(state, { sessionId: 's-a', question: '这句为什么这样' });
    sideQuestion(state, { sessionId: 's-b', question: '那句呢' });
    openPreview(state, { sessionId: 's-a', name: '甲的预览' });
    openPreview(state, { sessionId: 's-b', name: '乙的预览' });

    expect(deleteSession(state, 's-a')).not.toBeNull();

    expect(state.sideQuestions.has('s-a')).toBe(false);
    expect(state.sideQuestions.has('s-b')).toBe(true);
    expect(state.previews.sources.map((source) => source['name'])).toEqual(['乙的预览']);
  });
});

describe('一次删一批会话（删小组、清最近删除）', () => {
  it('几个会话的消息一起清掉，在回话的那个跳过，别的会话一条不动', () => {
    const state = createGroupState(1);
    createGroup(state, { name: '甲群', members: ['claude'] });
    for (const id of ['s-a', 's-b', 's-c', 's-d']) createSession(state, { id });
    for (const id of ['s-a', 's-b', 's-c', 's-d']) {
      appendMessage(state, { sessionId: id, memberId: 'user', role: 'user', text: `${id} 的话` });
    }
    // s-c 还有成员在回话：这一批里跳过它。
    state.running = new Map([['s-c', new Map([['claude', 1]])]]);
    const sessionsRef = state.sessions;

    const removed = deleteSessions(state, ['s-a', 's-b', 's-c']);

    expect(removed.map((session) => session.id)).toEqual(['s-a', 's-b']);
    expect(state.sessions).toBe(sessionsRef);
    expect(state.sessions.map((session) => session.id)).toEqual(
      expect.arrayContaining(['s-c', 's-d']),
    );
    expect(state.sessions.some((session) => ['s-a', 's-b'].includes(session.id))).toBe(false);
    const left = state.messages.map((message) => message.sessionId);
    expect(left).not.toContain('s-a');
    expect(left).not.toContain('s-b');
    expect(left).toEqual(expect.arrayContaining(['s-c', 's-d']));
    expect(deleteSessions(state, ['不存在'])).toEqual([]);
  });
});

describe('消息正文限长', () => {
  const LIMIT = 200000;

  it('超过上限：截到上限，末尾注明原长', () => {
    const state = createGroupState(1);
    createGroup(state, { name: '甲群', members: ['claude'] });
    createSession(state, { id: 's-long' });
    const original = '甲'.repeat(LIMIT + 1);

    const message = appendMessage(state, { sessionId: 's-long', text: original });
    const note = `（超长，已截断，原长 ${LIMIT + 1} 字）`;

    expect(message.text).toBe(`${'甲'.repeat(LIMIT)}${note}`);
    expect(message.text.endsWith(note)).toBe(true);
  });

  it('正好到上限：原样存，不加注明', () => {
    const state = createGroupState(1);
    createGroup(state, { name: '甲群', members: ['claude'] });
    createSession(state, { id: 's-exact' });
    const original = '乙'.repeat(LIMIT);

    const message = appendMessage(state, { sessionId: 's-exact', text: original });

    expect(MESSAGE_TEXT_LIMIT === LIMIT).toBe(true);
    expect(message.text).toBe(original);
    expect(message.text.length).toBe(LIMIT);
  });
});

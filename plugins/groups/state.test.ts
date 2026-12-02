/** 群服务后台：第一次打开自动建「主对话」的三条规则。 */
import { describe, expect, it } from 'vitest';
import { createDefaultGroup, createGroup, createGroupState, DEFAULT_GROUP_NAME } from './state.mjs';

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

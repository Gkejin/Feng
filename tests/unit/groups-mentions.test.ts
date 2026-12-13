import { describe, expect, it } from 'vitest';

const { createGroup, createGroupState, createSession } =
  await import('../../plugins/groups/state.mjs');
const { resolveMentions } = await import('../../plugins/groups/mentions.mjs');
const { recipientsFor, sendMessage } = await import('../../plugins/groups/timeline.mjs');

function seeded() {
  const state = createGroupState();
  createGroup(state, { id: 'g', name: '群', members: ['claude', 'codex'] });
  createSession(state, { id: 'c1', groupId: 'g', appTitle: '会话一' });
  state.availableMembers = [
    { id: 'claude', label: 'Claude Code' },
    { id: 'codex', label: 'Codex' },
  ];
  return state;
}

describe('群聊点名：认不出的当场提示、在册的才发、带空格的名字点得中', () => {
  it('@陌生人 当场回错误，这条不记也不发', () => {
    const state = seeded();
    const before = state.messages.length;
    const sent = sendMessage(state, { sessionId: 'c1', text: '@陌生人 做点事' });
    expect(sent).toEqual({ error: '认不出 @陌生人' });
    expect(state.messages).toHaveLength(before);
  });

  it('@Claude Code 带空格的名字能点中', () => {
    const parsed = resolveMentions('@Claude Code 做点事', [
      { id: 'claude', name: 'Claude Code', status: 'idle' },
    ]);
    expect(parsed.memberIds).toEqual(['claude']);
    expect(parsed.text).toBe('做点事');
    expect(parsed.unresolved).toEqual([]);
  });

  it('已下线的成员不在收件人里', () => {
    const state = seeded();
    state.availableMembers = [
      { id: 'claude', label: 'Claude Code' },
      { id: 'codex', label: 'Codex' },
      { id: 'ghost', label: 'Ghost', status: 'offline' } as { id: string; label: string },
    ];
    const got = recipientsFor(state, { sessionId: 'c1', groupId: 'g', text: '@Ghost 在吗' });
    expect(got.memberIds).not.toContain('ghost');
    expect(got.memberIds).toEqual([]);
  });

  it('a@b.com 不当点名', () => {
    const parsed = resolveMentions('发到 a@b.com 看看', [
      { id: 'claude', name: 'Claude Code', status: 'idle' },
    ]);
    expect(parsed.memberIds).toEqual([]);
    expect(parsed.unresolved).toEqual([]);
    expect(parsed.text).toBe('发到 a@b.com 看看');
  });
});

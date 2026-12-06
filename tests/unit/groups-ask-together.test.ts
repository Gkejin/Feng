import { describe, expect, it } from 'vitest';

// 覆盖：plugins/groups 时间线（一问多答 askId）与落盘读回
const { createGroup, createGroupState, createSession } =
  await import('../../plugins/groups/state.mjs');
const { applyMemberUpdate, sendMessage } = await import('../../plugins/groups/timeline.mjs');
const persistUrl = new URL('../../plugins/groups/persist.mjs', import.meta.url).href;
const { createGroupsPersistence } = (await import(persistUrl)) as unknown as {
  createGroupsPersistence: (store: unknown) => {
    restore: (state: unknown) => void;
    sync: (state: unknown) => void;
    saveItems: (state: unknown, items: unknown[]) => void;
  };
};

function seeded() {
  const state = createGroupState();
  createGroup(state, { id: 'g', name: '群', members: ['claude', 'codex'] });
  createSession(state, { id: 'c1', groupId: 'g', appTitle: '会话一' });
  return state;
}

function reply(memberId: string, text: string, round = 1) {
  return {
    conversationId: 'c1',
    sessionId: `c1~${memberId}`,
    memberId,
    round,
    kind: 'message',
    text,
  };
}

// sendMessage 可能是 { error } 或 null，收窄出成功结果，失败直接抛错
function sentResult(sent: ReturnType<typeof sendMessage>) {
  if (!sent) throw new Error('sendMessage 返回 null');
  if ('error' in sent) throw new Error(`sendMessage 出错：${sent.error}`);
  return sent;
}

function fakeStore() {
  const rows: {
    groups: Map<string, Record<string, unknown>>;
    sessions: Map<string, Record<string, unknown>>;
    messages: Map<string, Record<string, unknown>>;
  } = { groups: new Map(), sessions: new Map(), messages: new Map() };
  return {
    load: () => ({
      groups: [...rows.groups.values()],
      sessions: [...rows.sessions.values()],
      messages: [...rows.messages.values()],
      extras: [],
    }),
    putGroup: (r: { id: string }) => rows.groups.set(r.id, r) && true,
    putSession: (r: { id: string }) => rows.sessions.set(r.id, r) && true,
    putMessage: (r: { id: string }) => rows.messages.set(r.id, r) && true,
    putExtra: () => true,
    deleteExtra: () => true,
  };
}

describe('一问多答 askId', () => {
  it('点名两人：用户消息有 askId，两人回复带同一个 askId', () => {
    const state = seeded();
    const sent = sentResult(sendMessage(state, { sessionId: 'c1', text: '@claude @codex 比一比' }));
    expect(sent.memberIds).toEqual(['claude', 'codex']);
    const askId = sent.message.detail?.['askId'];
    expect(typeof askId).toBe('string');
    expect(sent.message.detail?.['askId']).toBe(askId);
    const a = applyMemberUpdate(state, reply('claude', '甲'));
    const b = applyMemberUpdate(state, reply('codex', '乙'));
    expect((a as { askId?: string } | null)?.askId).toBe(askId);
    expect((b as { askId?: string } | null)?.askId).toBe(askId);
  });

  it('单独点名一人：回复不带 askId，并清掉上一次的', () => {
    const state = seeded();
    sendMessage(state, { sessionId: 'c1', text: '@claude @codex 比一比' });
    const single = sentResult(sendMessage(state, { sessionId: 'c1', text: '@claude 再说一次' }));
    expect(single.message.detail?.['askId']).toBeUndefined();
    const a = applyMemberUpdate(state, reply('claude', '甲', 2));
    expect((a as { askId?: string } | null)?.askId).toBeUndefined();
    expect(
      (applyMemberUpdate(state, reply('codex', '乙')) as { askId?: string } | null)?.askId,
    ).toBeDefined();
  });

  it('存盘读回后 askId 还在', () => {
    const state = seeded();
    const store = fakeStore();
    const persistence = createGroupsPersistence(store);
    const sent = sentResult(sendMessage(state, { sessionId: 'c1', text: '@claude @codex 比一比' }));
    const item = applyMemberUpdate(state, reply('claude', '甲'));
    persistence.sync(state);
    persistence.saveItems(state, item ? [item] : []);
    const fresh = createGroupState();
    createGroupsPersistence(store).restore(fresh);
    const user = fresh.messages.find((m: { role: string }) => m.role === 'user');
    const back = fresh.messages.find((m: { role: string }) => m.role === 'message');
    const sentAskId = sent.message.detail?.['askId'];
    expect(user?.detail?.['askId']).toBe(sentAskId);
    expect((back as { askId?: string } | undefined)?.askId).toBe(sentAskId);
  });
});

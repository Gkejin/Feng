/**
 * 群聊重启后的两处续写问题：
 * - 流式输出中途关应用再开，成员同轮续写的分片要并回原来那条，不裂成两条半截消息；
 * - 重启时还挂着等批的签条，恢复后内存和库里都要立刻是已失效。
 */
import { describe, expect, it } from 'vitest';

const { createGroupState } = await import('../../plugins/groups/state.mjs');
const { applyMemberUpdate } = await import('../../plugins/groups/timeline.mjs');
// persist.mjs 没有配套声明，照 groups-persist-retry.test.ts 的惯例用 URL 动态导入。
const persistUrl = new URL('../../plugins/groups/persist.mjs', import.meta.url).href;
const { createGroupsPersistence } = (await import(persistUrl)) as unknown as {
  createGroupsPersistence: (store: unknown) => {
    restore: (state: unknown) => void;
    sync: (state: unknown) => void;
    saveItems: (state: unknown, items: unknown[]) => void;
    deleteSession: (sessionId: string, messageIds: string[]) => void;
  };
};

/** 假 store：带真实外键约束，load 把存进去的整份读回来，写进去的留在 Map 里好断言。 */
function fakeStore() {
  const groups = new Map<string, unknown>();
  const sessions = new Map<string, unknown>();
  const messages = new Map<string, unknown>();
  const extras: { kind: string; id: string; payload: unknown }[] = [];
  return {
    groups,
    sessions,
    messages,
    extras,
    load() {
      return {
        groups: [...groups.values()],
        sessions: [...sessions.values()],
        messages: [...messages.values()],
        extras,
      };
    },
    putGroup(record: Record<string, unknown> & { id: string }) {
      groups.set(record.id, record);
      return true;
    },
    putSession(record: Record<string, unknown> & { id: string; groupId: string }) {
      if (!groups.has(record.groupId)) return false;
      sessions.set(record.id, record);
      return true;
    },
    putMessage(record: Record<string, unknown> & { id: string; sessionId: string }) {
      if (!sessions.has(record.sessionId)) return false;
      messages.set(record.id, record);
      return true;
    },
    putExtra(kind: string, id: string, payload: unknown) {
      const index = extras.findIndex((item) => item.kind === kind && item.id === id);
      if (payload === null) {
        if (index !== -1) extras.splice(index, 1);
      } else if (index !== -1) {
        extras[index] = { kind, id, payload };
      } else {
        extras.push({ kind, id, payload });
      }
    },
    deleteSession(sessionId: string) {
      sessions.delete(sessionId);
    },
  };
}

/** 甲群、主会话先放进假库，消息由各用例自己放。 */
function seededStore() {
  const store = fakeStore();
  store.putGroup({
    id: 'g-1',
    name: '甲群',
    roles: [],
    roster: [{ id: 'claude' }],
    createdAt: 1,
    updatedAt: 1,
  });
  store.putSession({
    id: 's-1',
    groupId: 'g-1',
    title: '主对话',
    titleSource: 'user',
    archived: false,
    createdAt: 1,
    updatedAt: 1,
  });
  return store;
}

describe('重启后续写', () => {
  it('流式输出中途重启：同轮续写并回原来那条，库里的在长标记也改写成已说完', () => {
    const store = seededStore();
    // 关应用前流式输出到一半：库里这条还挂着在长的标记。
    store.putMessage({
      id: 'm-1',
      sessionId: 's-1',
      groupId: 'g-1',
      text: '前半截',
      memberId: 'claude',
      role: 'message',
      at: 1,
      seq: 1,
      extra: { round: 1, streaming: true },
    });

    const persistence = createGroupsPersistence(store);
    const state = createGroupState();
    persistence.restore(state);

    // 内存当已说完，库里也不再挂着在长的标记。
    const restored = state.messages.find((item) => item.id === 'm-1') as
      { streaming?: boolean } | undefined;
    expect(restored?.streaming).toBe(false);
    expect((store.messages.get('m-1') as { extra: { streaming?: boolean } }).extra.streaming).toBe(
      false,
    );

    // 同轮续写：并回原来那条，不另起一条。
    const continued = applyMemberUpdate(state, {
      conversationId: 's-1',
      memberId: 'claude',
      round: 1,
      kind: 'message',
      text: '后半截',
    });
    expect(continued?.id).toBe('m-1');
    expect(continued?.text).toBe('前半截后半截');
    expect(
      state.messages.filter((item) => item.sessionId === 's-1' && item.memberId === 'claude'),
    ).toHaveLength(1);

    // 换一轮才另起一条：同轮合并没有把轮次并混。
    const next = applyMemberUpdate(state, {
      conversationId: 's-1',
      memberId: 'claude',
      round: 2,
      kind: 'message',
      text: '下一轮',
    });
    expect(next?.id).not.toBe('m-1');
    expect(
      state.messages.filter((item) => item.sessionId === 's-1' && item.memberId === 'claude'),
    ).toHaveLength(2);
  });

  it('重启时还挂着等批的签条：恢复后内存和库里都是已失效', () => {
    const store = seededStore();
    store.putMessage({
      id: 'm-2',
      sessionId: 's-1',
      groupId: 'g-1',
      text: '改文件',
      memberId: 'claude',
      role: 'tool_call',
      at: 2,
      seq: 2,
      extra: { round: 1, detail: { toolCallId: 't-1', approval: 'pending' } },
    });
    store.putMessage({
      id: 'm-3',
      sessionId: 's-1',
      groupId: 'g-1',
      text: '问一句',
      memberId: 'claude',
      role: 'tool_call',
      at: 3,
      seq: 3,
      extra: { round: 1, detail: { toolCallId: 't-2', approval: 'pending', kind: 'question' } },
    });

    const persistence = createGroupsPersistence(store);
    const state = createGroupState();
    persistence.restore(state);

    // 内存里签条已失效，问句类的顺手定案。
    const restored = state.messages.find((item) => item.id === 'm-2') as
      { detail?: Record<string, unknown> } | undefined;
    expect(restored?.detail?.['approval']).toBe('expired');
    expect(restored?.detail?.['approvalExpiredBy']).toBe('restart');
    const question = state.messages.find((item) => item.id === 'm-3') as
      { detail?: Record<string, unknown> } | undefined;
    expect(question?.detail?.['approval']).toBe('expired');
    expect(question?.detail?.['status']).toBe('completed');

    // 恢复时改过的立即落盘：库里读回来也是已失效。
    const inStore = store.messages.get('m-2') as {
      extra: { detail: Record<string, unknown> };
    };
    expect(inStore.extra.detail['approval']).toBe('expired');
    expect(inStore.extra.detail['approvalExpiredBy']).toBe('restart');
    const questionInStore = store.messages.get('m-3') as {
      extra: { detail: Record<string, unknown> };
    };
    expect(questionInStore.extra.detail['approval']).toBe('expired');
    expect(questionInStore.extra.detail['status']).toBe('completed');
  });
});

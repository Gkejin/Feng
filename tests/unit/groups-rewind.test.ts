/**
 * 帮手小组：把某条消息（含）之后的时间线标成已收起（rewound）。内容不删，界面折叠着能展开；
 * 会话记下收起时间、这次新收起的条数和要补上下文的成员；messageId 找不到回错。
 */
import { describe, expect, it } from 'vitest';

const { appendMessage, createGroup, createGroupState, createSession, listMessages, rewindSession } =
  await import('../../plugins/groups/state.mjs');
// persist.mjs 没有配套声明，照 groups-ask-together.test.ts 的惯例用 URL 动态导入。
const persistUrl = new URL('../../plugins/groups/persist.mjs', import.meta.url).href;
const { createGroupsPersistence } = (await import(persistUrl)) as unknown as {
  createGroupsPersistence: (store: unknown) => {
    restore: (state: unknown) => void;
    sync: (state: unknown) => void;
    saveItems: (state: unknown, items: unknown[]) => void;
  };
};

interface RewindOk {
  ok: true;
  rewoundCount: number;
  rewindPending: string[];
  items: unknown[];
}

function seeded() {
  const state = createGroupState();
  createGroup(state, { id: 'g-1', name: '甲群' });
  const session = createSession(state, { id: 's-main', appTitle: '帮手小组', groupId: 'g-1' });
  appendMessage(state, {
    id: 'm-1',
    sessionId: session.id,
    text: '第一句',
    memberId: 'user',
    role: 'user',
    at: 1,
  });
  appendMessage(state, {
    id: 'm-2',
    sessionId: session.id,
    text: '第二句',
    memberId: 'claude',
    role: 'message',
    at: 2,
  });
  appendMessage(state, {
    id: 'm-3',
    sessionId: session.id,
    text: '第三句',
    memberId: 'codex',
    role: 'message',
    at: 3,
  });
  return { state, session };
}

/** 单测里的假库：和 groups:store 服务一样的形状，消息按 id 覆盖，数据留在内存里。 */
function memoryStore() {
  const groups = new Map<string, Record<string, unknown>>();
  const sessions = new Map<string, Record<string, unknown>>();
  const messages = new Map<string, Record<string, unknown>>();
  const extras: { kind: string; id: string; payload: unknown }[] = [];
  return {
    load() {
      return {
        groups: [...groups.values()].map((record) => ({ ...record })),
        sessions: [...sessions.values()].map((record) => ({ ...record })),
        messages: [...messages.values()].map((record) => ({ ...record })),
        extras: extras.map((entry) => ({ ...entry })),
      };
    },
    putGroup(record: Record<string, unknown>) {
      groups.set(String(record['id']), record);
    },
    putSession(record: Record<string, unknown>) {
      sessions.set(String(record['id']), record);
    },
    putMessage(record: Record<string, unknown>) {
      messages.set(String(record['id']), record);
    },
    putExtra(kind: string, id: string, payload: unknown) {
      extras.push({ kind, id, payload });
    },
  };
}

describe('回到这句之前：把收起点和它之后的消息标成已收起', () => {
  it('收起点和它之后带 rewound 标记，之前的不带，内容不删', () => {
    const { state, session } = seeded();
    const result = rewindSession(state, {
      sessionId: session.id,
      messageId: 'm-2',
    }) as unknown as RewindOk;
    expect(result.ok).toBe(true);
    expect(result.rewoundCount).toBe(2);
    const messages = listMessages(state, { sessionId: session.id });
    expect(messages.map((item) => item.id)).toEqual(['m-1', 'm-2', 'm-3']);
    expect(messages.map((item) => item.text)).toEqual(['第一句', '第二句', '第三句']);
    expect(messages[0]?.rewound).toBeUndefined();
    expect(messages[1]?.rewound).toBe(true);
    expect(messages[2]?.rewound).toBe(true);
    // 会话记下收起时间和这次收起的条数、要补上下文的成员名单
    expect(typeof session.rewoundAt).toBe('number');
    expect(session.rewoundCount).toBe(2);
    expect(session.rewindPending).toEqual(['claude', 'codex']);
  });

  it('再收起一次只把还没标过的标上', () => {
    const { state, session } = seeded();
    const first = rewindSession(state, {
      sessionId: session.id,
      messageId: 'm-3',
    }) as unknown as RewindOk;
    expect(first.rewoundCount).toBe(1);
    const second = rewindSession(state, {
      sessionId: session.id,
      messageId: 'm-2',
    }) as unknown as RewindOk;
    expect(second.ok).toBe(true);
    expect(second.rewoundCount).toBe(1);
    const messages = listMessages(state, { sessionId: session.id });
    expect(messages.map((item) => item.rewound === true)).toEqual([false, true, true]);
    expect(session.rewoundCount).toBe(1);
  });

  it('messageId 找不到回错', () => {
    const { state, session } = seeded();
    const result = rewindSession(state, {
      sessionId: session.id,
      messageId: '不存在的消息',
    }) as unknown as { ok: false; error: string };
    expect(result.ok).toBe(false);
    expect(result.error).toBe('message-not-found');
  });

  it('存盘重载后标记还在', () => {
    const store = memoryStore();
    const { state, session } = seeded();
    const persistence = createGroupsPersistence(store);
    persistence.sync(state);
    const result = rewindSession(state, {
      sessionId: session.id,
      messageId: 'm-2',
    }) as unknown as RewindOk;
    expect(result.ok).toBe(true);
    persistence.saveItems(state, result.items);
    const reloaded = createGroupState();
    createGroupsPersistence(store).restore(reloaded);
    const messages = listMessages(reloaded, { sessionId: session.id });
    expect(messages.map((item) => item.id)).toEqual(['m-1', 'm-2', 'm-3']);
    expect(messages[0]?.rewound).toBeUndefined();
    expect(messages[1]?.rewound).toBe(true);
    expect(messages[2]?.rewound).toBe(true);
  });
});

/**
 * 帮手小组：把某条消息（含）之后的时间线标成已收起（rewound）。内容不删，界面折叠着能展开；
 * 会话记下收起时间、这次新收起的条数和要补上下文的成员；messageId 找不到回错。
 * 收起之后成员下一次发话：先关掉它那条旧会话，头一句话带上没收起的历史，带过一次就不再带。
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

// 收起之后补上下文用得上：拼没收起的历史、跳过正要说的这句。
const { withRewindContext } =
  (await import('../../plugins/groups/fork-context.mjs')) as unknown as {
    withRewindContext: (
      state: unknown,
      conversationId: string,
      text: string,
      labelOf: (id: string) => string,
      skipMessageId?: string,
    ) => string;
  };

const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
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

describe('收起状态跟着会话存盘、重启读回', () => {
  it('收起后存盘，新建一份 state 从同一个 store 读回，会话上三项都在', () => {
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
    const restored = reloaded.sessions.find((item) => item.id === session.id);
    expect(restored).toBeDefined();
    expect(typeof restored?.rewoundAt).toBe('number');
    expect(restored?.rewoundAt).toBe(session.rewoundAt);
    expect(restored?.rewoundCount).toBe(2);
    expect(restored?.rewindPending).toEqual(['claude', 'codex']);
  });

  it('名单清空后存盘读回为空数组', () => {
    const store = memoryStore();
    const { state, session } = seeded();
    const persistence = createGroupsPersistence(store);
    persistence.sync(state);
    rewindSession(state, { sessionId: session.id, messageId: 'm-2' });
    // 成员补过一次上下文，名单清空
    session.rewindPending = [];
    persistence.sync(state);
    const reloaded = createGroupState();
    createGroupsPersistence(store).restore(reloaded);
    const restored = reloaded.sessions.find((item) => item.id === session.id);
    expect(restored?.rewindPending).toEqual([]);
  });

  it('库里没有这三项的旧会话读回不报错，也不带这三项', () => {
    const store = memoryStore();
    // 旧版本写进库的会话：没有 rewoundAt/rewoundCount/rewindPending
    store.putSession({
      id: 's-old',
      groupId: 'g-1',
      title: '旧会话',
      titleSource: 'auto',
      archived: false,
      createdAt: 1,
      updatedAt: 1,
    });
    const reloaded = createGroupState();
    expect(() => createGroupsPersistence(store).restore(reloaded)).not.toThrow();
    const restored = reloaded.sessions.find((item) => item.id === 's-old');
    expect(restored).toBeDefined();
    expect(restored?.rewoundAt).toBeUndefined();
    expect(restored?.rewoundCount).toBeUndefined();
    expect(restored?.rewindPending).toBeUndefined();
  });
});

describe('收起后要补上下文的成员：被点名没回话的也算', () => {
  /** 建一个带名单的群会话：成员 claude、codex，会话在 g-1 里。 */
  function groupWithMembers() {
    const state = createGroupState();
    createGroup(state, { id: 'g-1', name: '甲群', members: ['claude', 'codex'] });
    const session = createSession(state, { id: 's-main', appTitle: '帮手小组', groupId: 'g-1' });
    return { state, session };
  }

  it('一句点名甲乙、只有甲回话：收起后名单有甲也有乙', () => {
    const { state, session } = groupWithMembers();
    const asked = appendMessage(state, {
      id: 'm-1',
      sessionId: session.id,
      text: '甲乙都来看这句',
      memberId: 'user',
      role: 'user',
      at: 1,
    });
    // timeline.mjs sendMessage 会在 user 消息上记 to：这句实际发给了甲乙
    asked.to = ['claude', 'codex'];
    appendMessage(state, {
      id: 'm-2',
      sessionId: session.id,
      text: '只有甲回了',
      memberId: 'claude',
      role: 'message',
      at: 2,
    });
    const result = rewindSession(state, {
      sessionId: session.id,
      messageId: 'm-1',
    }) as unknown as RewindOk;
    expect(result.ok).toBe(true);
    // 甲回了话进名单；乙被点名没回话，靠这句的 to 也进名单
    expect(result.rewindPending).toEqual(['claude', 'codex']);
  });

  it('收起点之前那句的 to 不算进名单', () => {
    const { state, session } = groupWithMembers();
    const asked = appendMessage(state, {
      id: 'm-1',
      sessionId: session.id,
      text: '甲乙都来看这句',
      memberId: 'user',
      role: 'user',
      at: 1,
    });
    asked.to = ['claude', 'codex'];
    appendMessage(state, {
      id: 'm-2',
      sessionId: session.id,
      text: '只有甲回了',
      memberId: 'claude',
      role: 'message',
      at: 2,
    });
    // 收起点在 m-2：m-1 那句虽然带 to，但没收起，不带进名单
    const result = rewindSession(state, {
      sessionId: session.id,
      messageId: 'm-2',
    }) as unknown as RewindOk;
    expect(result.ok).toBe(true);
    expect(result.rewindPending).toEqual(['claude']);
  });

  it('没有 to 的旧 user 消息被收起时名单是全群成员', () => {
    const { state, session } = groupWithMembers();
    // 加 to 这个字段之前发的旧消息：没有 to
    appendMessage(state, {
      id: 'm-1',
      sessionId: session.id,
      text: '旧话',
      memberId: 'user',
      role: 'user',
      at: 1,
    });
    const result = rewindSession(state, {
      sessionId: session.id,
      messageId: 'm-1',
    }) as unknown as RewindOk;
    expect(result.ok).toBe(true);
    // 不知道实际发给谁，就把整个群名单都算上
    expect(result.rewindPending).toEqual(['claude', 'codex']);
  });
});

describe('收起之后给成员补上下文', () => {
  it('拼上没收起的历史，收起的和正要说的这句都不带', () => {
    const { state, session } = seeded();
    // m-1 是用户说的，m-2、m-3 是成员回的：两处都从 m-2 收起。
    rewindSession(state, { sessionId: session.id, messageId: 'm-2' });
    const labelOf = (id: string) => (id === 'claude' ? 'Claude Code' : id);
    const said = withRewindContext(state, session.id, '换个方向', labelOf);
    expect(said).toContain('你：第一句');
    expect(said).not.toContain('第二句');
    expect(said).not.toContain('第三句');
    expect(said.endsWith('换个方向')).toBe(true);
  });
});

type Payload = Record<string, unknown>;

/** 群服务的假上下文：不接任何服务，事件就地派给监听者，推出去的事件全记下来备查。 */
function serverHarness() {
  const listeners = new Map<string, Set<(payload: Payload) => void>>();
  const emitted: { type: string; payload: Payload }[] = [];
  const ctx = {
    reflect: {
      get(): never {
        throw new Error('没有这个服务');
      },
    },
    on(event: string, listener: (payload: Payload) => void): () => boolean {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
    emit(event: string, payload: Payload) {
      emitted.push({ type: event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  /** 发给这个成员的 ACP 命令，按发出的先后。 */
  const acpOf = (memberId: string) =>
    emitted
      .filter((entry) => entry.type === 'acp/command' && entry.payload['memberId'] === memberId)
      .map((entry) => entry.payload);
  const opsOf = (memberId: string) => acpOf(memberId).map((payload) => String(payload['op']));
  const saidOf = (memberId: string) =>
    acpOf(memberId).filter((payload) => payload['op'] === 'prompt');
  /** 时间线里这句消息的编号，收起时要用。 */
  const messageIdOf = (text: string) => {
    for (let index = emitted.length - 1; index >= 0; index -= 1) {
      const entry = emitted[index];
      const items = Array.isArray(entry?.payload['items']) ? entry.payload['items'] : [];
      for (const item of items as Payload[]) {
        if (item['text'] === text) return String(item['id']);
      }
    }
    return '';
  };
  return { ctx, emitted, acpOf, opsOf, saidOf, messageIdOf };
}

const labelOfMember = (id: string) => id;

/** 建好群和会话，成员是 claude、codex。 */
async function startedSession() {
  const harness = serverHarness();
  await groupsServer.default(harness.ctx, {});
  harness.ctx.emit('groups/command', {
    op: 'createGroup',
    id: 'g-1',
    name: '甲群',
    members: ['claude', 'codex'],
  });
  harness.ctx.emit('groups/command', {
    op: 'createSession',
    id: 's-1',
    groupId: 'g-1',
    appTitle: '帮手小组',
  });
  // 每句都交给这两个成员：不点名时只发群名单头一个。
  const send = (text: string) =>
    harness.ctx.emit('groups/command', {
      op: 'send',
      sessionId: 's-1',
      memberIds: ['claude', 'codex'],
      text,
    });
  const rewind = (text: string) =>
    harness.ctx.emit('groups/command', {
      op: 'rewindSession',
      sessionId: 's-1',
      messageId: harness.messageIdOf(text),
    });
  /** 成员回一句：时间线里落一条它的消息。 */
  const reply = (memberId: string, text: string) =>
    harness.ctx.emit('member/update', {
      type: 'member/update',
      pluginId: 'acp-driver',
      memberId,
      conversationId: 's-1',
      kind: 'message',
      text,
      round: 1,
    });
  return { ...harness, send, rewind, reply };
}

describe('收起以后成员下一次发话', () => {
  it('先关掉旧会话，头一句话带上这句之前的、不带收起的', async () => {
    const h = await startedSession();
    h.send('把构建脚本改快点');
    expect(h.opsOf('claude')).toEqual(['prompt']);
    h.reply('claude', '先看看现在多慢');
    h.reply('codex', '我来改');
    h.rewind('先看看现在多慢');
    h.send('换个方向');
    // 先关这条成员会话，再发这句话
    expect(h.opsOf('claude')).toEqual(['prompt', 'close', 'prompt']);
    expect(h.acpOf('claude')[1]?.['sessionId']).toBe('s-1~claude');
    const said = String(h.saidOf('claude').at(-1)?.['text']);
    expect(said).toContain('你：把构建脚本改快点');
    expect(said).not.toContain('先看看现在多慢');
    expect(said).not.toContain('我来改');
    expect(said.endsWith('换个方向')).toBe(true);
    expect(h.opsOf('codex')).toEqual(['prompt', 'close', 'prompt']);
  });

  it('带过一次就不再关也不再拼', async () => {
    const h = await startedSession();
    h.send('把构建脚本改快点');
    h.reply('claude', '先看看现在多慢');
    h.reply('codex', '我来改');
    h.rewind('先看看现在多慢');
    h.send('换个方向');
    h.send('再往下说');
    expect(h.opsOf('claude')).toEqual(['prompt', 'close', 'prompt', 'prompt']);
    expect(h.saidOf('claude').at(-1)?.['text']).toBe('再往下说');
  });

  it('从第一句收起时不拼历史，只关旧会话', async () => {
    const h = await startedSession();
    h.send('把构建脚本改快点');
    h.reply('claude', '先看看现在多慢');
    h.rewind('把构建脚本改快点');
    h.send('换个方向');
    expect(h.opsOf('claude')).toEqual(['prompt', 'close', 'prompt']);
    expect(h.saidOf('claude').at(-1)?.['text']).toBe('换个方向');
    expect(
      withRewindContext({ messages: [], sessions: [] }, 's-1', '换个方向', labelOfMember),
    ).toBe('换个方向');
  });
});

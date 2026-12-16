/**
 * 群会话分叉的侧边会话（mode: 'side'）：前情是原会话最近一条压缩摘要、加上摘要之后的全部对话，
 * 顺序和原会话发请求时一致，请求前缀逐字相同；分叉会话记 sourceSessionId 和 kind: 'side'；
 * 分叉之后原会话新说的话不进侧边会话。两个 fork op 都收 mode: 'side'。
 */
import { describe, expect, it } from 'vitest';

const {
  appendMessage,
  createGroup,
  createGroupState,
  createSession,
  forkSession,
  forkSessionFromSummary,
  listMessages,
  recordCompaction,
} = await import('../../plugins/groups/state.mjs');

const { applyMemberUpdate } = (await import('../../plugins/groups/timeline.mjs')) as unknown as {
  applyMemberUpdate: (state: unknown, input: Record<string, unknown>, now?: number) => unknown;
};

const { forkTranscript, withForkContext } =
  (await import('../../plugins/groups/fork-context.mjs')) as unknown as {
    forkTranscript: (state: unknown, session: unknown, labelOf: (id: string) => string) => string;
    withForkContext: (
      state: unknown,
      conversationId: string,
      memberId: string,
      text: string,
      labelOf: (id: string) => string,
    ) => string;
  };

const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

type Payload = Record<string, unknown>;

/** 分叉出来的会话：kind 和 sourceSessionId 是这次要看的两个标记。 */
interface ForkRecord extends Record<string, unknown> {
  id: string;
  kind?: string;
  sourceSessionId?: string;
  forkMessageId?: string | null;
}

const labelOf = (id: string) => (id === 'claude' ? 'Claude Code' : id);

/** 一个会话：压缩之前有两句老话；摘要和它之后的话由各用例自己加。 */
function seeded() {
  const state = createGroupState();
  createGroup(state, { id: 'g-1', name: '甲群', members: ['claude', 'codex'] });
  const session = createSession(state, { id: 's-main', appTitle: '主会话', groupId: 'g-1' });
  appendMessage(state, {
    id: 'm-1',
    sessionId: session.id,
    text: '压缩前第一句',
    memberId: 'user',
    role: 'user',
    at: 1,
  });
  appendMessage(state, {
    id: 'm-2',
    sessionId: session.id,
    text: '压缩前的回话',
    memberId: 'claude',
    role: 'message',
    at: 2,
  });
  return { state, session };
}

/** 成员推来一条压缩摘要：时间线里落一条 role 'compaction' 的条目，正文就是摘要。 */
function compact(state: unknown, sessionId: string, summary: string, at: number) {
  applyMemberUpdate(
    state,
    {
      conversationId: sessionId,
      memberId: 'claude',
      kind: 'compaction',
      text: JSON.stringify({ sessionUpdate: 'compaction', summary }),
      round: 1,
    },
    at,
  );
}

function sideOf(state: { sessions: unknown[] }, id: string): ForkRecord | undefined {
  return (state.sessions as ForkRecord[]).find((item) => item.id === id);
}

describe('侧边会话的前情：最近一条压缩摘要加之后全部对话', () => {
  it('有摘要时只带摘要和摘要之后的话，压缩之前的不要', () => {
    const { state } = seeded();
    compact(state, 's-main', '前面在调构建脚本', 3);
    appendMessage(state, {
      id: 'm-4',
      sessionId: 's-main',
      text: '压缩后第一句',
      memberId: 'user',
      role: 'user',
      at: 4,
    });
    appendMessage(state, {
      id: 'm-5',
      sessionId: 's-main',
      text: '压缩后的回话',
      memberId: 'claude',
      role: 'message',
      at: 5,
    });

    const fork = forkSession(state, {
      id: 's-side',
      sessionId: 's-main',
      fromMessageId: 'm-5',
      mode: 'side',
    }) as unknown as ForkRecord | null;
    expect(fork?.kind).toBe('side');
    expect(fork?.sourceSessionId).toBe('s-main');

    const said = withForkContext(state, 's-side', 'codex', '接着看', labelOf);
    expect(said).toContain('摘要：前面在调构建脚本');
    expect(said).toContain('你：压缩后第一句');
    expect(said).toContain('Claude Code：压缩后的回话');
    expect(said).not.toContain('压缩前第一句');
    expect(said).not.toContain('压缩前的回话');
    expect(said.endsWith('接着看')).toBe(true);
  });

  it('没有摘要时从头带全部对话', () => {
    const { state } = seeded();
    forkSession(state, { id: 's-side', sessionId: 's-main', fromMessageId: 'm-2', mode: 'side' });
    const said = withForkContext(state, 's-side', 'codex', '接着看', labelOf);
    expect(said).toContain('你：压缩前第一句');
    expect(said).toContain('Claude Code：压缩前的回话');
    expect(said).not.toContain('摘要：');
  });

  it('请求前缀和原会话同一段对话逐字相同、顺序一致', () => {
    const { state } = seeded();
    compact(state, 's-main', '前面在调构建脚本', 3);
    appendMessage(state, {
      id: 'm-4',
      sessionId: 's-main',
      text: '压缩后第一句',
      memberId: 'user',
      role: 'user',
      at: 4,
    });
    appendMessage(state, {
      id: 'm-5',
      sessionId: 's-main',
      text: '压缩后的回话',
      memberId: 'claude',
      role: 'message',
      at: 5,
    });
    forkSession(state, { id: 's-side', sessionId: 's-main', fromMessageId: 'm-5', mode: 'side' });

    // 原会话按发请求的顺序拼出来的一段：摘要、你说的、成员回的
    const expected = [
      '摘要：前面在调构建脚本',
      '你：压缩后第一句',
      'Claude Code：压缩后的回话',
    ].join('\n\n');
    expect(forkTranscript(state, sideOf(state, 's-side'), labelOf)).toBe(expected);

    // 侧边会话带走的消息和原会话同一段逐条对得上，顺序也一样
    const sideRows = listMessages(state, { sessionId: 's-side' }).map((item) => item.text);
    const sourceRows = listMessages(state, { sessionId: 's-main' })
      .filter((item) => item.at >= 3)
      .map((item) => item.text);
    expect(sideRows).toEqual(sourceRows);

    // 发给成员的那句话，前缀就是这一段原文，后面才接这次要说的
    const said = withForkContext(state, 's-side', 'codex', '接着看', labelOf);
    expect(said).toContain(expected);
  });

  it('分叉之后原会话新说的话不进侧边会话', () => {
    const { state } = seeded();
    forkSession(state, { id: 's-side', sessionId: 's-main', fromMessageId: 'm-2', mode: 'side' });
    const before = forkTranscript(state, sideOf(state, 's-side'), labelOf);
    appendMessage(state, {
      id: 'm-9',
      sessionId: 's-main',
      text: '分叉之后才说的',
      memberId: 'user',
      role: 'user',
      at: 9,
    });
    const after = forkTranscript(state, sideOf(state, 's-side'), labelOf);
    expect(after).toBe(before);
    expect(after).not.toContain('分叉之后才说的');
    expect(listMessages(state, { sessionId: 's-side' }).map((item) => item.text)).not.toContain(
      '分叉之后才说的',
    );
  });

  it('摘要只在压缩记录表里也当前情开头', () => {
    const { state } = seeded();
    recordCompaction(state, { id: 'c-1', sessionId: 's-main', summary: '这一段压过了', at: 3 });
    appendMessage(state, {
      id: 'm-4',
      sessionId: 's-main',
      text: '之后的话',
      memberId: 'user',
      role: 'user',
      at: 4,
    });
    forkSession(state, { id: 's-side', sessionId: 's-main', mode: 'side' });
    const said = withForkContext(state, 's-side', 'codex', '接着看', labelOf);
    expect(said).toContain('摘要：这一段压过了');
    expect(said).toContain('你：之后的话');
    expect(said).not.toContain('压缩前第一句');
  });

  it('从摘要新开侧边会话：给的摘要打头，接原会话摘要之后的全部对话', () => {
    const { state } = seeded();
    compact(state, 's-main', '原会话压过一次', 3);
    appendMessage(state, {
      id: 'm-4',
      sessionId: 's-main',
      text: '之后的话',
      memberId: 'user',
      role: 'user',
      at: 4,
    });
    const fork = forkSessionFromSummary(state, {
      id: 's-side',
      sessionId: 's-main',
      summary: '换个说法：前面在调构建脚本',
      mode: 'side',
    }) as unknown as ForkRecord | null;
    expect(fork?.kind).toBe('side');
    expect(fork?.sourceSessionId).toBe('s-main');
    const said = withForkContext(state, 's-side', 'codex', '接着看', labelOf);
    expect(said).toContain('摘要：换个说法：前面在调构建脚本');
    expect(said).toContain('你：之后的话');
    expect(said).not.toContain('压缩前第一句');
    expect(said).not.toContain('原会话压过一次');
  });
});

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
  const saidOf = (memberId: string) =>
    acpOf(memberId).filter((payload) => payload['op'] === 'prompt');
  return { ctx, emitted, acpOf, saidOf };
}

/** 最后一份推出去的群状态里带回来的分叉会话。 */
function lastFork(emitted: { type: string; payload: Payload }[]): ForkRecord | null {
  for (let index = emitted.length - 1; index >= 0; index -= 1) {
    const state = emitted[index]?.payload['state'];
    if (typeof state !== 'object' || state === null) continue;
    const fork = (state as Payload)['fork'];
    if (typeof fork === 'object' && fork !== null) return fork as ForkRecord;
  }
  return null;
}

/**
 * 建好群和会话，成员是 claude、codex；发一句、回一句。
 * compacted 时中间插一条压缩摘要：压缩之前那句就不该进侧边会话的前情。
 */
async function startedSession(options: { compacted?: boolean } = {}) {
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
  harness.ctx.emit('groups/command', {
    op: 'send',
    sessionId: 's-1',
    memberIds: ['claude', 'codex'],
    text: '把构建脚本改快点',
  });
  if (options.compacted === true) {
    harness.ctx.emit('member/update', {
      type: 'member/update',
      pluginId: 'acp-driver',
      memberId: 'claude',
      conversationId: 's-1',
      kind: 'compaction',
      text: JSON.stringify({ sessionUpdate: 'compaction', summary: '旧的压缩摘要' }),
      round: 1,
    });
  }
  harness.ctx.emit('member/update', {
    type: 'member/update',
    pluginId: 'acp-driver',
    memberId: 'claude',
    conversationId: 's-1',
    kind: 'message',
    text: '先看看现在多慢',
    round: 1,
  });
  return harness;
}

describe('两个分叉 op 都认 mode: side', () => {
  it('forkSession 分出来的会话记 kind 和来源，成员的下一句话带上原会话的对话', async () => {
    const h = await startedSession();
    h.ctx.emit('groups/command', {
      op: 'forkSession',
      id: 's-side',
      sessionId: 's-1',
      fromMessageId: '',
      mode: 'side',
    });
    const fork = lastFork(h.emitted);
    expect(fork?.kind).toBe('side');
    expect(fork?.sourceSessionId).toBe('s-1');

    h.ctx.emit('groups/command', {
      op: 'send',
      sessionId: 's-side',
      memberIds: ['codex'],
      text: '接着说',
    });
    const said = String(h.saidOf('codex').at(-1)?.['text']);
    expect(said).toContain('把构建脚本改快点');
    expect(said).toContain('先看看现在多慢');
    // 正要说的这句不进前情，只出现在最后
    expect(said.match(/接着说/gu)).toHaveLength(1);
    expect(said.endsWith('接着说')).toBe(true);
  });

  it('forkFromSummary 分出来的会话也记 kind: side，带上摘要和之后的对话', async () => {
    const h = await startedSession({ compacted: true });
    h.ctx.emit('groups/command', {
      op: 'forkFromSummary',
      id: 's-side-2',
      sessionId: 's-1',
      summary: '前面在调构建脚本',
      mode: 'side',
    });
    const fork = lastFork(h.emitted);
    expect(fork?.kind).toBe('side');
    expect(fork?.sourceSessionId).toBe('s-1');

    h.ctx.emit('groups/command', {
      op: 'send',
      sessionId: 's-side-2',
      memberIds: ['codex'],
      text: '接着说',
    });
    const said = String(h.saidOf('codex').at(-1)?.['text']);
    // 给的摘要顶上原来那条，后面接的只有摘要之后的话
    expect(said).toContain('摘要：前面在调构建脚本');
    expect(said).not.toContain('旧的压缩摘要');
    expect(said).not.toContain('把构建脚本改快点');
    expect(said).toContain('先看看现在多慢');
    expect(said.endsWith('接着说')).toBe(true);
  });

  it('不带 mode 的 forkSession 照旧全量复制，不记 kind', async () => {
    const h = await startedSession();
    h.ctx.emit('groups/command', {
      op: 'forkSession',
      id: 's-fork',
      sessionId: 's-1',
      fromMessageId: '',
    });
    const fork = lastFork(h.emitted);
    expect(fork?.kind).toBeUndefined();
    expect(fork?.sourceSessionId).toBe('s-1');
  });

  it('侧边会话共用原会话的档和文件夹；普通分叉不带', async () => {
    const h = await startedSession();
    h.ctx.emit('groups/command', {
      op: 'setSessionPermission',
      sessionId: 's-1',
      permissionTier: 'read-only',
    });
    h.ctx.emit('groups/command', {
      op: 'setSessionWorkspaces',
      sessionId: 's-1',
      workspaces: ['C:\\work\\repo'],
    });
    h.ctx.emit('groups/command', {
      op: 'forkSession',
      id: 's-side',
      sessionId: 's-1',
      fromMessageId: '',
      mode: 'side',
    });
    const side = lastFork(h.emitted);
    expect(side?.['permissionTier']).toBe('read-only');
    expect(side?.['workspaces']).toEqual(['C:\\work\\repo']);

    h.ctx.emit('groups/command', { op: 'forkSession', id: 's-fork', sessionId: 's-1' });
    const plain = lastFork(h.emitted);
    expect(plain?.id).toBe('s-fork');
    expect(plain?.['permissionTier']).toBeUndefined();
    expect(plain?.['workspaces']).toBeUndefined();
  });
});

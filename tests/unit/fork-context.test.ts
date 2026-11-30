/**
 * 分出去的会话：时间线连轮次和细节一起复制（签条不跟过去），成员那边是新会话，
 * 头一回收到的话前面带上分出来之前的对话；它回过话以后就不再带。
 */
import { describe, expect, it } from 'vitest';

const { appendMessage, createGroup, createGroupState, createSession, forkSession, listMessages } =
  await import('../../plugins/groups/state.mjs');
const { forkTranscript, withForkContext, FORK_CONTEXT_MAX_CHARS } =
  await import('../../plugins/groups/fork-context.mjs');

const labelOf = (id: string) => (id === 'claude' ? 'Claude Code' : id);

function seeded() {
  const state = createGroupState();
  createGroup(state, { id: 'g-1', name: '甲群' });
  const source = createSession(state, { id: 's-main', appTitle: '重构文档站', groupId: 'g-1' });
  appendMessage(state, {
    id: 'm-1',
    sessionId: source.id,
    text: '把构建脚本改快点',
    memberId: 'user',
    role: 'user',
    at: 1,
  });
  appendMessage(state, {
    id: 'm-2',
    sessionId: source.id,
    text: '先看看现在多慢',
    memberId: 'claude',
    role: 'message',
    at: 2,
  });
  const tool = appendMessage(state, {
    id: 'm-3',
    sessionId: source.id,
    text: '读 package.json',
    memberId: 'claude',
    role: 'tool_call',
    at: 3,
    detail: { toolCallId: 't-1', status: 'completed', approval: 'pending', approvalId: 'ap-1' },
  });
  tool.round = 1;
  return { state, source };
}

describe('分出去的会话', () => {
  it('复制轮次和细节，签条不跟过去', () => {
    const { state, source } = seeded();
    const fork = forkSession(state, { id: 's-fork', sessionId: source.id, title: '换个方向' });
    expect(fork).toMatchObject({ id: 's-fork', sourceSessionId: 's-main', forkMessageId: 'm-3' });
    const copied = listMessages(state, { sessionId: 's-fork' });
    expect(copied.map((item) => item.text)).toEqual([
      '把构建脚本改快点',
      '先看看现在多慢',
      '读 package.json',
    ]);
    expect(copied[2]).toMatchObject({
      round: 1,
      detail: { toolCallId: 't-1', status: 'completed' },
    });
    expect(copied[2]?.detail).not.toHaveProperty('approval');
    expect(copied[2]?.detail).not.toHaveProperty('approvalId');
  });

  it('成员头一回收到的话带上分出来之前的对话；回过话以后不再带', () => {
    const { state, source } = seeded();
    const fork = forkSession(state, { id: 's-fork', sessionId: source.id });
    const first = withForkContext(state, 's-fork', 'claude', '换成增量构建试试', labelOf);
    expect(first).toContain('从「重构文档站」分出来的');
    expect(first).toContain('你：把构建脚本改快点');
    expect(first).toContain('Claude Code：先看看现在多慢');
    // 工具调用不带。
    expect(first).not.toContain('读 package.json');
    expect(first.endsWith('换成增量构建试试')).toBe(true);

    appendMessage(state, {
      sessionId: 's-fork',
      text: '好，我改成增量',
      memberId: 'claude',
      role: 'message',
      at: (fork?.createdAt ?? 0) + 1,
    });
    expect(withForkContext(state, 's-fork', 'claude', '再快点', labelOf)).toBe('再快点');
    // 别的成员还没回过：照样带。
    expect(withForkContext(state, 's-fork', 'codex', '你看看', labelOf)).toContain(
      '你：把构建脚本改快点',
    );
  });

  it('不是分出来的会话原样发；前情太长只留最近的', () => {
    const { state, source } = seeded();
    expect(withForkContext(state, source.id, 'claude', '原样', labelOf)).toBe('原样');
    const long = createSession(state, { id: 's-long', appTitle: '长会话', groupId: 'g-1' });
    appendMessage(state, {
      sessionId: long.id,
      text: '字'.repeat(FORK_CONTEXT_MAX_CHARS + 500),
      memberId: 'user',
      role: 'user',
      at: 1,
    });
    const fork = forkSession(state, { id: 's-long-fork', sessionId: long.id });
    const transcript = forkTranscript(state, fork, labelOf);
    expect(transcript.startsWith('（更早的省略了）')).toBe(true);
    expect(transcript.length).toBeLessThanOrEqual(FORK_CONTEXT_MAX_CHARS + 20);
  });
});

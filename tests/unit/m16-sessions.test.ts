import { describe, expect, it } from 'vitest';
import { renderSessionMarkdown } from '../../packages/contracts/src/index';

const {
  appendMessage,
  archiveSession,
  closeSideQuestion,
  createGroup,
  createGroupState,
  createSession,
  forkSession,
  forkSessionFromSummary,
  listMessages,
  listSessionsByMember,
  restoreSession,
  searchHistory,
  sideQuestion,
} = await import('../../plugins/groups/state.mjs');

function seeded() {
  const state = createGroupState();
  createGroup(state, { id: 'g-a', name: '甲群' });
  return state;
}

describe('M16 会话增强后端', () => {
  it('从第 2 条分叉，两边之后各写各的', () => {
    const state = seeded();
    const source = createSession(state, { id: 's-main', appTitle: '主会话' });
    for (const item of [
      { id: 'm1', text: '第一条' },
      { id: 'm2', text: '第二条' },
      { id: 'm3', text: '第三条' },
    ]) {
      appendMessage(state, {
        id: item.id,
        sessionId: source.id,
        text: item.text,
        memberId: '甲',
        role: 'member',
        at: 1000 + Number(item.id.slice(1)),
      });
    }

    const fork = forkSession(state, {
      sessionId: source.id,
      fromMessageId: 'm2',
      title: '分叉会话',
    });
    expect(fork).not.toBeNull();
    expect(fork?.title).toBe('分叉会话');
    expect(fork?.sourceSessionId).toBe('s-main');
    expect(fork?.forkMessageId).toBe('m2');
    expect(listMessages(state, { sessionId: fork?.id ?? '' }).map((item) => item.text)).toEqual([
      '第一条',
      '第二条',
    ]);
    const mainIds = listMessages(state, { sessionId: source.id }).map((item) => item.id);
    expect(mainIds).toEqual(['m1', 'm2', 'm3']);
    expect(listMessages(state, { sessionId: fork?.id ?? '' }).map((item) => item.id)).not.toEqual(
      mainIds,
    );

    appendMessage(state, { sessionId: source.id, text: '主会话新话', memberId: '甲', at: 2000 });
    appendMessage(state, { sessionId: fork?.id ?? '', text: '分叉新话', memberId: '乙', at: 2001 });
    expect(listMessages(state, { sessionId: source.id }).at(-1)?.text).toBe('主会话新话');
    expect(listMessages(state, { sessionId: fork?.id ?? '' }).at(-1)?.text).toBe('分叉新话');
    expect(
      listMessages(state, { sessionId: source.id }).some((item) => item.text === '分叉新话'),
    ).toBe(false);
    expect(
      listMessages(state, { sessionId: fork?.id ?? '' }).some((item) => item.text === '主会话新话'),
    ).toBe(false);
  });

  it('从摘要新开只有一条系统消息且来源记对', () => {
    const state = seeded();
    const source = createSession(state, { id: 's-main', appTitle: '主会话' });
    appendMessage(state, { sessionId: source.id, text: '原话', memberId: '甲', at: 1 });

    const fork = forkSessionFromSummary(state, {
      sessionId: source.id,
      summary: '这是摘要',
      title: '摘要新开',
    });
    expect(fork?.sourceSessionId).toBe('s-main');
    const messages = listMessages(state, { sessionId: fork?.id ?? '' });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ text: '这是摘要', role: 'system' });
    expect(listMessages(state, { sessionId: source.id })).toHaveLength(1);
  });

  it('导出 Markdown 带标题、成员名和执行条文字', () => {
    const state = seeded();
    const session = createSession(state, { id: 's-export', appTitle: '导出标题' });
    appendMessage(state, {
      sessionId: session.id,
      text: '结论正文',
      memberId: '甲成员',
      at: 1,
    });
    const text = renderSessionMarkdown(
      listMessages(state, { sessionId: session.id }),
      { bars: [{ title: '执行步骤', body: '执行条结果文字' }], steps: [] },
      { title: session.title, now: 1_700_000_000_000 },
    );
    expect(text.split('\n')[0]).toBe('# 导出标题');
    expect(text).toContain('导出时间：');
    expect(text).toContain('甲成员');
    expect(text).toContain('结论正文');
    expect(text).toContain('执行步骤');
    expect(text).toContain('执行条结果文字');
  });

  it('按成员列会话、按关键字搜历史，恢复后可继续追加', () => {
    const state = seeded();
    const first = createSession(state, { id: 's-a', appTitle: '甲的会话' });
    const second = createSession(state, { id: 's-b', appTitle: '乙的会话' });
    appendMessage(state, {
      id: 'm-old',
      sessionId: first.id,
      text: '上周的关键词消息',
      memberId: '甲',
      at: 1000,
    });
    appendMessage(state, { sessionId: second.id, text: '另一条', memberId: '乙', at: 2000 });
    expect(listSessionsByMember(state, '甲').map((item) => item.id)).toEqual(['s-a']);
    expect(listSessionsByMember(state, '乙').map((item) => item.id)).toEqual(['s-b']);

    expect(archiveSession(state, first.id)?.archived).toBe(true);
    const hits = searchHistory(state, '关键词');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ sessionId: 's-a', messageId: 'm-old' });
    expect(hits[0]?.snippet).toContain('上周的关键词消息');
    expect(restoreSession(state, first.id)?.archived).toBe(false);
    appendMessage(state, { sessionId: first.id, text: '恢复后接着说', memberId: '甲', at: 3000 });
    expect(listMessages(state, { sessionId: first.id }).at(-1)?.text).toBe('恢复后接着说');
  });

  it('侧边提问只快照主会话，前后消息条数不变', () => {
    const state = seeded();
    const session = createSession(state, { id: 's-side', appTitle: '侧边提问' });
    appendMessage(state, { sessionId: session.id, text: '主话一', memberId: '甲', at: 1 });
    appendMessage(state, { sessionId: session.id, text: '主话二', memberId: '乙', at: 2 });
    const before = listMessages(state, { sessionId: session.id }).length;

    const result = sideQuestion(state, { sessionId: session.id, question: '顺口一问' });
    expect(result.question).toBe('顺口一问');
    expect(result.messageCount).toBe(before);
    expect(result.messages.map((item) => item.text)).toEqual(['主话一', '主话二']);
    expect(listMessages(state, { sessionId: session.id })).toHaveLength(before);
    expect(closeSideQuestion(state, session.id)).toBe(1);
    expect(closeSideQuestion(state, session.id)).toBe(0);
    expect(listMessages(state, { sessionId: session.id })).toHaveLength(before);
  });
});

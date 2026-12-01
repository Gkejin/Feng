import { describe, expect, it } from 'vitest';
import {
  appendMessage,
  createGroupState,
  createSession,
  ensureSessionTitles,
  searchSessions,
} from '../../plugins/groups/state.mjs';

function stateWithSession() {
  const state = createGroupState();
  createSession(state, { id: 's-1', groupId: 'g-1' });
  return state;
}

function userMessage(text: string) {
  return { sessionId: 's-1', memberId: 'user', role: 'user', text, at: 1 };
}

function graphemeLength(text: string): number {
  return [...new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(text)].length;
}

function expectedTitle(text: string): string {
  const parts = [...new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(text)].map(
    (part) => part.segment,
  );
  return parts.length > 24 ? `${parts.slice(0, 24).join('')}…` : text;
}

describe('会话标题在后端落库', () => {
  it('用户第一句话按字形簇取前 24 段，不拆表情和生僻字', () => {
    const cases = ['😀'.repeat(30), '𠮷'.repeat(30), 'a' + '𠮷'.repeat(20), '👨‍👩‍👧'.repeat(30)];
    for (const text of cases) {
      const state = stateWithSession();
      appendMessage(state, userMessage(text));
      const title = state.sessions[0]?.title ?? '';
      expect(title).toBe(expectedTitle(text));
      expect(graphemeLength(title)).toBe(graphemeLength(text) > 24 ? 25 : graphemeLength(text));
      expect(title).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      expect(title).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    }
  });

  it('正好 24 个字不加省略号，25 个字才截断补省略号', () => {
    const exact = '一'.repeat(24);
    const over = '二'.repeat(25);
    const exactState = stateWithSession();
    appendMessage(exactState, userMessage(exact));
    expect(exactState.sessions[0]?.title).toBe(exact);
    const overState = stateWithSession();
    appendMessage(overState, userMessage(over));
    expect(overState.sessions[0]?.title).toBe(`${'二'.repeat(24)}…`);
  });

  it('第 24 个字是表情时按字形簇保留，省略号不切坏组合', () => {
    const text = `${'一'.repeat(23)}👨‍👩‍👧二二二`;
    const state = stateWithSession();
    appendMessage(state, userMessage(text));
    const title = state.sessions[0]?.title ?? '';
    expect(title).toBe(`${'一'.repeat(23)}👨‍👩‍👧…`);
    expect(graphemeLength(title)).toBe(25);
    expect(title).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(title).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });

  it('成员先说话不算标题，用户首句才写；后续消息不再自动改', () => {
    const state = stateWithSession();
    appendMessage(state, {
      sessionId: 's-1',
      memberId: 'fake-member',
      role: 'message',
      text: '成员先说',
      at: 1,
    });
    expect(state.sessions[0]?.title).toBe('');
    appendMessage(state, userMessage('用户第一句\n第二行'));
    expect(state.sessions[0]?.title).toBe('用户第一句');
    appendMessage(state, userMessage('后来这句话'));
    expect(state.sessions[0]?.title).toBe('用户第一句');
  });

  it('读取时补了占位「新对话」的，用户第一句到了照样换成这句；人改过名的不换', () => {
    const state = stateWithSession();
    appendMessage(state, {
      sessionId: 's-1',
      memberId: 'feng',
      role: 'message',
      text: '欢迎',
      at: 1,
    });
    ensureSessionTitles(state);
    expect(state.sessions[0]?.title).toBe('新对话');
    appendMessage(state, userMessage('帮我列个出行清单'));
    expect(state.sessions[0]?.title).toBe('帮我列个出行清单');

    const renamed = stateWithSession();
    renamed.sessions[0]!.title = '新对话';
    renamed.sessions[0]!.titleSource = 'renamed';
    appendMessage(renamed, userMessage('这句不该当标题'));
    expect(renamed.sessions[0]?.title).toBe('新对话');
  });

  it('老空标题读取时补齐并存进同一个 title，没有用户首句写新会话', () => {
    const state = stateWithSession();
    appendMessage(state, userMessage('😀'.repeat(30)));
    state.sessions[0]!.title = '';
    state.sessions[0]!.titleSource = 'first-message';
    expect(ensureSessionTitles(state)).toBe(true);
    expect(state.sessions[0]?.title).toBe(`${'😀'.repeat(24)}…`);
    expect(ensureSessionTitles(state)).toBe(false);

    const empty = stateWithSession();
    expect(ensureSessionTitles(empty)).toBe(true);
    expect(empty.sessions[0]?.title).toBe('新对话');

    // 改名前存下的默认标题「新会话」换成现在的叫法；人自己改成这个名字的不动
    const legacy = stateWithSession();
    legacy.sessions[0]!.title = '新会话';
    legacy.sessions[0]!.titleSource = 'first-message';
    expect(ensureSessionTitles(legacy)).toBe(true);
    expect(legacy.sessions[0]?.title).toBe('新对话');
    const renamed = stateWithSession();
    renamed.sessions[0]!.title = '新会话';
    renamed.sessions[0]!.titleSource = 'renamed';
    expect(ensureSessionTitles(renamed)).toBe(false);
    expect(renamed.sessions[0]?.title).toBe('新会话');
  });

  it('搜索按落库后的标题匹配，新对话和首句关键词都搜得到', () => {
    const state = stateWithSession();
    appendMessage(state, userMessage('整理发布说明'));
    expect(searchSessions(state, '整理发布').map((session) => session.id)).toEqual(['s-1']);
    const old = stateWithSession();
    expect(searchSessions(old, '新对话').map((session) => session.id)).toEqual(['s-1']);
    expect(old.sessions[0]?.title).toBe('新对话');
  });

  it('库里读回的默认名没有 titleSource，第一句到了也换成首句', () => {
    const state = stateWithSession();
    state.sessions[0]!.title = '新对话';
    delete (state.sessions[0] as { titleSource?: string }).titleSource;
    appendMessage(state, userMessage('帮我整理发布说明'));
    expect(state.sessions[0]?.title).toBe('帮我整理发布说明');
  });
});

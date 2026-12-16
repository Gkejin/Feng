import { createStore, EMPTY_WORKSPACE, type ComposerDraft, type WorkspaceData } from '@host';
import { describe, expect, it, vi } from 'vitest';
import { addToSession } from './quote';

const QUOTE = {
  kind: 'add',
  from: '画布「海报」',
  text: '选中的 1 块：\n- 文字块 t1：要暖色',
} as const;
const FILE = { name: 'a.png', path: 'D:/画布/海报/素材/a.png' };

function workspaceOf(data: WorkspaceData) {
  const store = createStore<WorkspaceData>(() => data);
  const saveDraft = vi.fn((key: string, draft: ComposerDraft) => {
    store.setState((state) => ({ ...state, drafts: { ...state.drafts, [key]: draft } }));
  });
  return { store, saveDraft };
}

function composerOf(accepts: boolean) {
  return {
    addQuote: vi.fn(() => accepts),
    quoteIntoText: vi.fn(
      (text: string) => `摘自 画布「海报」：\n> 引用${text === '' ? '' : `\n\n${text}`}`,
    ),
  };
}

describe('画布「添加到会话」走输入框的引用口子', () => {
  it('有会话时引用交给输入框服务挂成引用块，附件并进草稿，原来打的字不动', () => {
    const workspace = workspaceOf({
      ...EMPTY_WORKSPACE,
      activeGroupId: 'g1',
      activeSessionId: 's1',
      drafts: { s1: { text: '看一下', attachments: [FILE] } },
    });
    const composer = composerOf(true);
    expect(
      addToSession(composer, workspace, QUOTE, [FILE, { name: 'b.svg', path: 'D:/b.svg' }]),
    ).toBe('');
    expect(composer.addQuote).toHaveBeenCalledWith('s1', QUOTE);
    expect(composer.quoteIntoText).not.toHaveBeenCalled();
    expect(workspace.store.getState().drafts['s1']).toEqual({
      text: '看一下',
      attachments: [FILE, { name: 'b.svg', path: 'D:/b.svg' }],
    });
  });

  it('只引用不带附件时不动草稿', () => {
    const workspace = workspaceOf({
      ...EMPTY_WORKSPACE,
      activeGroupId: 'g1',
      activeSessionId: 's1',
    });
    const composer = composerOf(true);
    expect(addToSession(composer, workspace, QUOTE, [])).toBe('');
    expect(workspace.saveDraft).not.toHaveBeenCalled();
  });

  it('还没发第一句的新对话：引用按存草稿的写法写进这个群的新对话草稿', () => {
    const workspace = workspaceOf({
      ...EMPTY_WORKSPACE,
      activeGroupId: 'g1',
      newSessionPending: true,
      drafts: { 'new:g1': { text: '先写的', attachments: [] } },
    });
    const composer = composerOf(false);
    expect(addToSession(composer, workspace, QUOTE, [FILE])).toBe('');
    expect(composer.quoteIntoText).toHaveBeenCalledWith('先写的', QUOTE);
    expect(workspace.store.getState().drafts['new:g1']).toEqual({
      text: '摘自 画布「海报」：\n> 引用\n\n先写的',
      attachments: [FILE],
    });
  });

  it('群聊没开、一个群都没有、输入框没准备好时说清原因，什么都不挂', () => {
    const composer = composerOf(true);
    expect(addToSession(composer, undefined, QUOTE, [])).toContain('群聊没开');
    const empty = workspaceOf(EMPTY_WORKSPACE);
    expect(addToSession(composer, empty, QUOTE, [FILE])).toContain('先在左栏建一个群');
    const ready = workspaceOf({ ...EMPTY_WORKSPACE, activeGroupId: 'g1', activeSessionId: 's1' });
    expect(addToSession(undefined, ready, QUOTE, [FILE])).toContain('输入框还没准备好');
    expect(empty.saveDraft).not.toHaveBeenCalled();
    expect(ready.saveDraft).not.toHaveBeenCalled();
    expect(composer.addQuote).not.toHaveBeenCalled();
  });
});

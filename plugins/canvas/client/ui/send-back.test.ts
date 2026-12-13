import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createStore, EMPTY_WORKSPACE, type ComposerDraft, type WorkspaceData } from '@host';
import { describe, expect, it, vi } from 'vitest';
import { ExportedLine } from './ExportedLine';
import { draftWithFiles, exportedAttachments, sendBackDraft, sendBackKey } from './send-back';

describe('导出结果发回群聊', () => {
  it('导出的每张都换成附件芯片，名字取文件名', () => {
    expect(exportedAttachments(['D:/导出/海报-1.png', 'D:/导出/海报-2.png', ''])).toEqual([
      { name: '海报-1.png', path: 'D:/导出/海报-1.png' },
      { name: '海报-2.png', path: 'D:/导出/海报-2.png' },
    ]);
  });

  it('多张全挂上；原来打的字和已挂的附件留着；同一个文件不挂两次', () => {
    const existing = {
      text: '看看这几张',
      attachments: [{ name: '旧.txt', path: 'D:/旧.txt' }],
    };
    const files = exportedAttachments(['D:/导出/a.png', 'D:/导出/b.png', 'D:/导出/a.png']);
    expect(draftWithFiles(existing, files)).toEqual({
      text: '看看这几张',
      attachments: [
        { name: '旧.txt', path: 'D:/旧.txt' },
        { name: 'a.png', path: 'D:/导出/a.png' },
        { name: 'b.png', path: 'D:/导出/b.png' },
      ],
    });
    const again = draftWithFiles(draftWithFiles(undefined, files), files);
    expect(again.attachments).toHaveLength(2);
    expect(again.text).toBe('');
  });

  it('挂到中栏正在看的对话；新对话按群存；一个群都没有就不挂', () => {
    const base: WorkspaceData = { ...EMPTY_WORKSPACE, activeGroupId: 'g1' };
    expect(sendBackKey({ ...base, activeSessionId: 's1' })).toBe('s1');
    expect(sendBackKey({ ...base, newSessionPending: true })).toBe('new:g1');
    expect(sendBackKey(EMPTY_WORKSPACE)).toBe('');
  });

  it('发回群聊只写草稿、不发送：多张全挂进正在看的对话', () => {
    const data: WorkspaceData = { ...EMPTY_WORKSPACE, activeGroupId: 'g1', activeSessionId: 's1' };
    const saved: [string, ComposerDraft][] = [];
    const send = vi.fn();
    const workspace = {
      store: createStore(() => data),
      saveDraft: (key: string, draft: ComposerDraft) => saved.push([key, draft]),
      send,
    };
    expect(sendBackDraft(workspace, ['D:/导出/a.png', 'D:/导出/b.png'])).toBe('');
    expect(saved).toEqual([
      [
        's1',
        {
          text: '',
          attachments: [
            { name: 'a.png', path: 'D:/导出/a.png' },
            { name: 'b.png', path: 'D:/导出/b.png' },
          ],
        },
      ],
    ]);
    expect(send).not.toHaveBeenCalled();
  });

  it('群聊没开、还没有对话时不挂，说清原因', () => {
    expect(sendBackDraft(undefined, ['D:/a.png'])).toContain('群聊没开');
    const empty = { store: createStore(() => EMPTY_WORKSPACE), saveDraft: vi.fn() };
    expect(sendBackDraft(empty, ['D:/a.png'])).toContain('还没有对话');
    expect(empty.saveDraft).not.toHaveBeenCalled();
  });

  it('结果行：文件夹是能点的路径，后面两个按钮', () => {
    const html = renderToStaticMarkup(
      createElement(ExportedLine, {
        exported: { count: 2, folder: 'D:/导出', written: ['D:/导出/a.png'], rest: '' },
        onSendBack: () => undefined,
      }),
    );
    expect(html).toContain('已导出 2 张到');
    expect(html).toMatch(/<button[^>]*class="cv-exported-path"[^>]*>D:\/导出<\/button>/u);
    expect(html.match(/<button type="button" class="btn">[^<]+<\/button>/gu)).toEqual([
      '<button type="button" class="btn">在文件夹中显示</button>',
      '<button type="button" class="btn">发回群聊</button>',
    ]);
  });
});

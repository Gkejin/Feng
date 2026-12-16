import { describe, expect, it } from 'vitest';
import type { WorktreeUndoItem } from '@feng/contracts';
import { changeName, emptyChangesText, latestRound, pickScope, reviewScopes } from './review-state';
import { previewNote, sizeText, truncatedText } from './preview-text';
import { undoDetailFrom } from './undo-items';
import { attachmentPath, sessionWorkspaces, workspaceRoots } from './side-workspace';
import { EMPTY_WORKSPACE } from '@host';

function item(id: string, taskId: string, createdAt: number): WorktreeUndoItem {
  return { id, taskId, createdAt } as unknown as WorktreeUndoItem;
}

describe('右栏审阅', () => {
  it('上一轮有改动才给；不是 git 仓库时不给未提交、相对分支', () => {
    expect(reviewScopes(2, null)).toEqual(['last', 'uncommitted', 'branch']);
    expect(reviewScopes(0, true)).toEqual(['uncommitted', 'branch']);
    expect(reviewScopes(1, false)).toEqual(['last']);
    expect(reviewScopes(0, false)).toEqual([]);
    expect(pickScope('last', ['uncommitted', 'branch'])).toBe('uncommitted');
    expect(pickScope('branch', ['last', 'branch'])).toBe('branch');
    expect(pickScope('branch', [])).toBeNull();
  });

  it('上一轮只取最近那件活写下的，其余算更早的；没记活号的单算一轮', () => {
    const changes = [item('a', 't2', 3), item('b', 't2', 2), item('c', 't1', 1)];
    expect(latestRound(changes)).toEqual({ latest: changes.slice(0, 2), earlier: 1 });
    expect(latestRound([item('x', '', 5), item('y', '', 4)])).toEqual({
      latest: [item('x', '', 5)],
      earlier: 1,
    });
    expect(latestRound([])).toEqual({ latest: [], earlier: 0 });
  });

  it('一行改动念路径、怎么变、加减几行；空的时候按范围说', () => {
    expect(
      changeName({ path: 'a.ts', status: 'modified', added: 3, removed: 1, binary: false }),
    ).toBe('a.ts，改过，加 3 行，删 1 行');
    expect(
      changeName({ path: 'p.png', status: 'untracked', added: null, removed: null, binary: true }),
    ).toBe('p.png，新文件，二进制');
    expect(emptyChangesText('branch', 'main')).toBe('和 main 比没有改动');
    expect(emptyChangesText('uncommitted', '')).toBe('没有未提交的改动');
  });

  it('预览的几句话：大小、截断、二进制、太大、空文件', () => {
    expect(sizeText(512)).toBe('512 字节');
    expect(sizeText(256 * 1024)).toBe('256 KB');
    expect(sizeText(1536)).toBe('1.5 KB');
    expect(truncatedText(256 * 1024)).toBe('文件太长，只显示前 256 KB');
    expect(previewNote({ kind: 'binary', mime: 'application/zip' }, 2048)).toBe(
      '二进制文件（application/zip），2 KB，这里不预览',
    );
    expect(previewNote({ kind: 'too-large', limit: 16 * 1024 * 1024 }, 20 * 1024 * 1024)).toBe(
      '文件有 20 MB，超过 16 MB，这里不预览',
    );
    expect(previewNote({ kind: 'text', text: '', truncated: false, limit: 1 }, 0)).toBe('空文件');
    expect(previewNote({ kind: 'text', text: 'x', truncated: false, limit: 1 }, 1)).toBe('');
  });

  it('撤回记录全文：只认 undoDetail 回包里这一条，报错照写', () => {
    expect(undoDetailFrom('u1', { op: 'undoHistory', errors: [] })).toBeNull();
    expect(
      undoDetailFrom('u1', {
        op: 'undoDetail',
        errors: [],
        undoDetail: { id: 'u2', beforeText: '', afterText: '' },
      }),
    ).toBeNull();
    expect(
      undoDetailFrom('u1', {
        op: 'undoDetail',
        errors: [],
        undoDetail: { id: 'u1', beforeText: null, afterText: 'x' },
      }),
    ).toEqual({ before: '', after: 'x' });
    expect(undoDetailFrom('u1', { op: 'undoDetail', errors: ['这条已经撤回过了'] })).toEqual({
      error: '这条已经撤回过了',
    });
  });

  it('会话的工作区当树根；添加到会话用完整路径，文件夹末尾带分隔符', () => {
    const data = {
      ...EMPTY_WORKSPACE,
      sessions: [{ id: 's1', workspaces: ['C:\\w\\proj', '/home/a/docs'] }],
    } as unknown as typeof EMPTY_WORKSPACE;
    expect(sessionWorkspaces(data, 's1')).toEqual(['C:\\w\\proj', '/home/a/docs']);
    expect(sessionWorkspaces(data, '')).toEqual([]);
    expect(sessionWorkspaces(data, 'nope')).toEqual([]);
    const [win, posix] = workspaceRoots(sessionWorkspaces(data, 's1'));
    expect(win).toEqual({ index: 0, name: 'proj', path: 'C:\\w\\proj' });
    expect(attachmentPath(win!, 'src/a.ts', false)).toBe('C:\\w\\proj\\src\\a.ts');
    expect(attachmentPath(win!, 'src', true)).toBe('C:\\w\\proj\\src\\');
    expect(attachmentPath(posix!, '', true)).toBe('/home/a/docs/');
  });
});

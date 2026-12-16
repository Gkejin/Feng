import { describe, expect, it } from 'vitest';
import type { WorkspaceEntry } from '@feng/contracts';
import {
  dirsToLoad,
  EMPTY_TREE_STATE,
  folderName,
  setExpanded,
  splitTreeKey,
  treeKey,
  treeMove,
  treeRows,
  withDir,
  withListed,
  type TreeRoot,
} from './file-tree';

const ROOT: TreeRoot = { index: 0, name: 'proj', path: '/w/proj' };

function entry(path: string, kind: WorkspaceEntry['kind'] = 'file'): WorkspaceEntry {
  return { name: path.slice(path.lastIndexOf('/') + 1), path, kind, ignored: false, heavy: false };
}

function listed(path: string, entries: WorkspaceEntry[], more = 0) {
  return { root: 0, path, entries, total: entries.length + more, more };
}

describe('右栏文件树的状态', () => {
  it('一开始只读根那层；读完再展开子文件夹才去读它', () => {
    expect(dirsToLoad(EMPTY_TREE_STATE, [ROOT])).toEqual([{ root: 0, path: '' }]);
    let state = withListed(EMPTY_TREE_STATE, listed('', [entry('src', 'dir'), entry('a.ts')]));
    expect(dirsToLoad(state, [ROOT])).toEqual([]);
    state = setExpanded(state, 0, 'src', true);
    expect(dirsToLoad(state, [ROOT])).toEqual([{ root: 0, path: 'src' }]);
    state = withDir(state, 0, 'src', { phase: 'loading' });
    expect(dirsToLoad(state, [ROOT])).toEqual([]);
  });

  it('只有一个工作区时不画根那行；展开的文件夹下面缩一层，在读、空、还有 N 项都有说明行', () => {
    let state = withListed(EMPTY_TREE_STATE, listed('', [entry('src', 'dir'), entry('a.ts')], 3));
    state = setExpanded(state, 0, 'src', true);
    let rows = treeRows(state, [ROOT]);
    expect(rows.map((row) => [row.kind, row.depth])).toEqual([
      ['entry', 1],
      ['note', 2],
      ['entry', 1],
      ['note', 1],
    ]);
    expect(rows[1]).toMatchObject({ note: 'loading' });
    expect(rows[3]).toMatchObject({ note: 'more', text: '还有 3 项没列出，到文件夹里看' });
    state = withListed(state, listed('src', []));
    rows = treeRows(state, [ROOT]);
    expect(rows[1]).toMatchObject({ kind: 'note', note: 'empty' });
    state = withDir(state, 0, 'src', { phase: 'error', error: '读不了' });
    expect(treeRows(state, [ROOT])[1]).toMatchObject({ note: 'error', text: '读不了' });
  });

  it('多个工作区各一行根；收起根就不再列它下面', () => {
    const second: TreeRoot = { index: 1, name: 'docs', path: '/w/docs' };
    let state = withListed(EMPTY_TREE_STATE, listed('', [entry('a.ts')]));
    state = withListed(state, { ...listed('', [entry('b.md')]), root: 1 });
    expect(treeRows(state, [ROOT, second]).map((row) => row.key)).toEqual([
      '0:',
      '0:a.ts',
      '1:',
      '1:b.md',
    ]);
    state = setExpanded(state, 1, '', false);
    expect(treeRows(state, [ROOT, second]).map((row) => row.key)).toEqual(['0:', '0:a.ts', '1:']);
    expect(dirsToLoad({ ...state, dirs: {} }, [ROOT, second])).toEqual([{ root: 0, path: '' }]);
  });

  it('收起一个文件夹时它下面展开着的也一起忘掉', () => {
    let state = setExpanded(EMPTY_TREE_STATE, 0, 'src', true);
    state = setExpanded(state, 0, 'src/lib', true);
    state = setExpanded(state, 0, 'srcx', true);
    state = setExpanded(state, 0, 'src', false);
    expect([...state.expanded]).toEqual([treeKey(0, 'srcx')]);
  });

  it('键盘：上下换行、右展开再进孩子、左收起再回父级、Enter 打开文件，说明行跳过', () => {
    let state = withListed(EMPTY_TREE_STATE, listed('', [entry('src', 'dir'), entry('a.ts')]));
    let rows = treeRows(state, [ROOT]);
    expect(treeMove(rows, '', 'ArrowDown')).toEqual({ kind: 'focus', key: '0:src' });
    expect(treeMove(rows, '0:src', 'ArrowRight')).toEqual({ kind: 'expand', key: '0:src' });
    state = setExpanded(state, 0, 'src', true);
    rows = treeRows(state, [ROOT]);
    // 还在读：说明行不是树项，往下直接到 a.ts。
    expect(treeMove(rows, '0:src', 'ArrowDown')).toEqual({ kind: 'focus', key: '0:a.ts' });
    expect(treeMove(rows, '0:src', 'ArrowRight')).toEqual({ kind: 'none' });
    state = withListed(state, listed('src', [entry('src/b.ts')]));
    rows = treeRows(state, [ROOT]);
    expect(treeMove(rows, '0:src', 'ArrowRight')).toEqual({ kind: 'focus', key: '0:src/b.ts' });
    expect(treeMove(rows, '0:src/b.ts', 'ArrowLeft')).toEqual({ kind: 'focus', key: '0:src' });
    expect(treeMove(rows, '0:src', 'ArrowLeft')).toEqual({ kind: 'collapse', key: '0:src' });
    expect(treeMove(rows, '0:src/b.ts', 'Enter')).toEqual({ kind: 'open', key: '0:src/b.ts' });
    expect(treeMove(rows, '0:src', 'Enter')).toEqual({ kind: 'collapse', key: '0:src' });
    expect(treeMove(rows, '0:src', 'End')).toEqual({ kind: 'focus', key: '0:a.ts' });
    expect(treeMove(rows, '0:a.ts', 'Home')).toEqual({ kind: 'focus', key: '0:src' });
    expect(treeMove(rows, '0:a.ts', 'ArrowDown')).toEqual({ kind: 'none' });
  });

  it('拆键、取文件夹名', () => {
    expect(splitTreeKey('2:src/a:b.ts')).toEqual({ root: 2, path: 'src/a:b.ts' });
    expect(folderName('C:\\work\\proj\\')).toBe('proj');
    expect(folderName('/w/proj')).toBe('proj');
  });
});

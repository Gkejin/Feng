/**
 * 右栏「文件」树的纯逻辑：哪几层读过、哪几层展开着、现在要画哪些行、键盘怎么走。
 * 只管界面里的状态，读目录交 workspace-files-api.ts；多个工作区各是一个根，根下按需一层层读。
 * 键位照 WAI-ARIA 的树：↑↓ 换行，→ 展开或进第一个孩子，← 收起或回父级，Enter 打开预览或展开，Home、End 到头到尾。
 */
import type { WorkspaceEntry, WorkspaceListResult } from '@feng/contracts';

/** 一层目录现在怎样：在读、读到了、读不了。 */
export type DirState =
  | { readonly phase: 'loading' }
  | {
      readonly phase: 'ready';
      readonly entries: readonly WorkspaceEntry[];
      readonly more: number;
    }
  | { readonly phase: 'error'; readonly error: string };

export interface TreeState {
  /** 展开着的目录（treeKey）；根默认展开，收起时记在 collapsedRoots。 */
  readonly expanded: ReadonlySet<string>;
  readonly collapsedRoots: ReadonlySet<number>;
  readonly dirs: Readonly<Record<string, DirState>>;
}

export const EMPTY_TREE_STATE: TreeState = {
  expanded: new Set(),
  collapsedRoots: new Set(),
  dirs: {},
};

/** 一个位置的键：第几个工作区加相对路径；根是「序号:」。 */
export function treeKey(root: number, path: string): string {
  return `${String(root)}:${path}`;
}

export interface TreeRoot {
  readonly index: number;
  /** 根那行写的名字：工作区文件夹名。 */
  readonly name: string;
  /** 完整位置，复制路径、添加到会话用。 */
  readonly path: string;
}

/** 树里画出来的一行。 */
export type TreeRow =
  | {
      readonly kind: 'root';
      readonly key: string;
      readonly root: number;
      readonly name: string;
      readonly expanded: boolean;
      readonly depth: 1;
    }
  | {
      readonly kind: 'entry';
      readonly key: string;
      readonly root: number;
      readonly entry: WorkspaceEntry;
      readonly expanded: boolean;
      readonly depth: number;
      readonly parent: string;
      readonly position: number;
      readonly size: number;
    }
  | {
      /** 在读、读不了、空文件夹、还有 N 项：只是说明，不是树项，键盘跳过。 */
      readonly kind: 'note';
      readonly key: string;
      readonly root: number;
      readonly path: string;
      readonly note: 'loading' | 'error' | 'empty' | 'more';
      readonly text: string;
      readonly depth: number;
    };

/** 这一行能不能展开：根、目录能；文件、链接不能。 */
export function canExpand(row: TreeRow): boolean {
  return row.kind === 'root' || (row.kind === 'entry' && row.entry.kind === 'dir');
}

function isExpanded(state: TreeState, root: number, path: string): boolean {
  return path === '' ? !state.collapsedRoots.has(root) : state.expanded.has(treeKey(root, path));
}

/** 展开或收起一个位置；收起时它下面展开着的也一起忘掉，再展开从这一层看起。 */
export function setExpanded(
  state: TreeState,
  root: number,
  path: string,
  open: boolean,
): TreeState {
  if (path === '') {
    const collapsedRoots = new Set(state.collapsedRoots);
    if (open) collapsedRoots.delete(root);
    else collapsedRoots.add(root);
    return { ...state, collapsedRoots };
  }
  const key = treeKey(root, path);
  const expanded = new Set(state.expanded);
  if (open) expanded.add(key);
  else {
    const prefix = `${key}/`;
    for (const item of state.expanded)
      if (item === key || item.startsWith(prefix)) expanded.delete(item);
  }
  return { ...state, expanded };
}

export function withDir(state: TreeState, root: number, path: string, dir: DirState): TreeState {
  return { ...state, dirs: { ...state.dirs, [treeKey(root, path)]: dir } };
}

/** 读到一层目录的回执，记进树里。 */
export function withListed(state: TreeState, result: WorkspaceListResult): TreeState {
  return withDir(state, result.root, result.path, {
    phase: 'ready',
    entries: result.entries,
    more: result.more,
  });
}

/** 展开着、还没读也没在读的那几层：界面据此去要。 */
export function dirsToLoad(
  state: TreeState,
  roots: readonly TreeRoot[],
): { root: number; path: string }[] {
  const wanted: { root: number; path: string }[] = [];
  for (const root of roots) {
    if (state.collapsedRoots.has(root.index)) continue;
    if (state.dirs[treeKey(root.index, '')] === undefined)
      wanted.push({ root: root.index, path: '' });
  }
  for (const key of state.expanded) {
    if (state.dirs[key] !== undefined) continue;
    const at = key.indexOf(':');
    const root = Number(key.slice(0, at));
    if (!roots.some((item) => item.index === root) || state.collapsedRoots.has(root)) continue;
    wanted.push({ root, path: key.slice(at + 1) });
  }
  return wanted;
}

/** 「还有 N 项」那句。 */
export function moreText(more: number): string {
  return `还有 ${String(more)} 项没列出，到文件夹里看`;
}

function childRows(
  state: TreeState,
  root: number,
  path: string,
  depth: number,
  out: TreeRow[],
): void {
  const key = treeKey(root, path);
  const dir = state.dirs[key];
  if (dir === undefined || dir.phase === 'loading') {
    out.push({
      kind: 'note',
      key: `${key}#loading`,
      root,
      path,
      note: 'loading',
      text: '正在读…',
      depth,
    });
    return;
  }
  if (dir.phase === 'error') {
    out.push({
      kind: 'note',
      key: `${key}#error`,
      root,
      path,
      note: 'error',
      text: dir.error,
      depth,
    });
    return;
  }
  if (dir.entries.length === 0 && dir.more === 0) {
    out.push({
      kind: 'note',
      key: `${key}#empty`,
      root,
      path,
      note: 'empty',
      text: '空文件夹',
      depth,
    });
    return;
  }
  dir.entries.forEach((entry, index) => {
    const open = entry.kind === 'dir' && isExpanded(state, root, entry.path);
    out.push({
      kind: 'entry',
      key: treeKey(root, entry.path),
      root,
      entry,
      expanded: open,
      depth,
      parent: key,
      position: index + 1,
      size: dir.entries.length,
    });
    if (open) childRows(state, root, entry.path, depth + 1, out);
  });
  if (dir.more > 0) {
    out.push({
      kind: 'note',
      key: `${key}#more`,
      root,
      path,
      note: 'more',
      text: moreText(dir.more),
      depth,
    });
  }
}

/**
 * 要画的行，从上到下。只有一个工作区时不画根那一行，直接从它的第一层开始（省一层缩进）；
 * 多个工作区时每个一行根，按工作区分开。
 */
export function treeRows(state: TreeState, roots: readonly TreeRoot[]): TreeRow[] {
  const out: TreeRow[] = [];
  if (roots.length === 1) {
    childRows(state, roots[0]!.index, '', 1, out);
    return out;
  }
  for (const root of roots) {
    const open = isExpanded(state, root.index, '');
    out.push({
      kind: 'root',
      key: treeKey(root.index, ''),
      root: root.index,
      name: root.name,
      expanded: open,
      depth: 1,
    });
    if (open) childRows(state, root.index, '', 2, out);
  }
  return out;
}

/** 键盘在树上按了一下，要做什么。 */
export type TreeMove =
  | { readonly kind: 'focus'; readonly key: string }
  | { readonly kind: 'expand'; readonly key: string }
  | { readonly kind: 'collapse'; readonly key: string }
  | { readonly kind: 'open'; readonly key: string }
  | { readonly kind: 'none' };

const NONE: TreeMove = { kind: 'none' };

/**
 * 树的键位。rows 是 treeRows 画出来的行，current 是焦点所在那行的键；说明行不是树项，跳过。
 * 焦点还没在任何一行上时，任何移动都先落到第一项。
 */
export function treeMove(rows: readonly TreeRow[], current: string, key: string): TreeMove {
  const items = rows.filter((row) => row.kind !== 'note');
  if (items.length === 0) return NONE;
  const at = items.findIndex((row) => row.key === current);
  if (at < 0)
    return ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)
      ? { kind: 'focus', key: items[0]!.key }
      : NONE;
  const row = items[at]!;
  switch (key) {
    case 'ArrowDown':
      return at + 1 < items.length ? { kind: 'focus', key: items[at + 1]!.key } : NONE;
    case 'ArrowUp':
      return at > 0 ? { kind: 'focus', key: items[at - 1]!.key } : NONE;
    case 'Home':
      return { kind: 'focus', key: items[0]!.key };
    case 'End':
      return { kind: 'focus', key: items[items.length - 1]!.key };
    case 'ArrowRight': {
      if (!canExpand(row)) return NONE;
      if (!row.expanded) return { kind: 'expand', key: row.key };
      const next = items[at + 1];
      return next?.kind === 'entry' && next.parent === row.key
        ? { kind: 'focus', key: next.key }
        : NONE;
    }
    case 'ArrowLeft': {
      if (canExpand(row) && row.expanded) return { kind: 'collapse', key: row.key };
      if (row.kind !== 'entry') return NONE;
      const parent = items.find((item) => item.key === row.parent);
      return parent === undefined ? NONE : { kind: 'focus', key: parent.key };
    }
    case 'Enter':
    case ' ':
      if (row.kind === 'entry' && row.entry.kind === 'file') return { kind: 'open', key: row.key };
      if (canExpand(row))
        return row.expanded ? { kind: 'collapse', key: row.key } : { kind: 'expand', key: row.key };
      return NONE;
    default:
      return NONE;
  }
}

/** 拆回第几个工作区和相对路径。 */
export function splitTreeKey(key: string): { root: number; path: string } {
  const at = key.indexOf(':');
  return { root: Number(key.slice(0, at)), path: key.slice(at + 1) };
}

/** 工作区路径的最后一段，当根的名字。 */
export function folderName(path: string): string {
  const parts = path.split(/[\\/]+/u).filter((part) => part !== '');
  return parts[parts.length - 1] ?? path;
}

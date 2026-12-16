/**
 * 右栏「文件」（走查第 31 条）：这段对话绑了工作区才出现，多个工作区各一个根；树一层层按需读，
 * 点文件在下半打开只读预览。右键（或菜单键、Shift+F10）：添加到会话、复制路径、在预览里看。
 * 读目录、读文件都经项目插件（projects.files.*），它只认会话上登记的工作区，越界的一律拒。
 */
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { WORKSPACE_FILES_OP, workspaceListOf } from '@feng/contracts';
import { Icon } from '@host';
import {
  dirsToLoad,
  EMPTY_TREE_STATE,
  setExpanded,
  splitTreeKey,
  treeKey,
  treeMove,
  treeRows,
  withDir,
  withListed,
  type TreeRoot,
  type TreeRow,
  type TreeState,
} from './file-tree';
import { FilePreview } from './FilePreview';
import { sizeText } from './preview-text';
import {
  addPathToSession,
  attachmentPath,
  useComposer,
  useShownWorkspaces,
} from './side-workspace';
import { copyText, isMenuKey, pointOf, SideMenu, type MenuItem, type MenuPoint } from './SideMenu';
import { requestWorkspaceFiles } from './workspace-files-api';
import './side-files.css';

const TREE_ID = 'side-files-tree';

function rowId(key: string): string {
  return `${TREE_ID}-${encodeURIComponent(key).replace(/%/gu, '_')}`;
}

function rowLabel(row: TreeRow): string {
  if (row.kind === 'root') return row.name;
  if (row.kind === 'note') return row.text;
  const { entry } = row;
  const parts = [entry.name];
  if (entry.kind === 'dir') parts.push('文件夹');
  if (entry.kind === 'link') parts.push('链接，不跟进去');
  if (entry.size !== undefined) parts.push(sizeText(entry.size));
  if (entry.ignored) parts.push('版本库忽略');
  return parts.join('，');
}

/** 换了对话或工作区就整块换新（按 key 重挂）：树从头读、预览关上，之前发出去的回执也不认。 */
export function FilesSection() {
  const { sessionId, roots, signature } = useShownWorkspaces();
  if (sessionId === '' || roots.length === 0) return null;
  return <FilesBody key={`${sessionId}\n${signature}`} sessionId={sessionId} roots={roots} />;
}

function FilesBody({ sessionId, roots }: { sessionId: string; roots: readonly TreeRoot[] }) {
  const composer = useComposer();
  const [tree, setTree] = useState<TreeState>(EMPTY_TREE_STATE);
  const [focusKey, setFocusKey] = useState('');
  const [open, setOpen] = useState<{ root: number; path: string } | null>(null);
  const [menu, setMenu] = useState<{ at: MenuPoint; row: TreeRow } | null>(null);
  const [notice, setNotice] = useState('');
  const treeBox = useRef<HTMLUListElement | null>(null);
  /** 点「重新读一遍」时加一：之前发出去的回执回来也不认。 */
  const generation = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // 展开着、还没读的那几层去要；一层一条命令，回来一条记一条。
  useEffect(() => {
    const wanted = dirsToLoad(tree, roots);
    if (wanted.length === 0) return;
    const current = generation.current;
    setTree((state) =>
      wanted.reduce(
        (next, item) => withDir(next, item.root, item.path, { phase: 'loading' }),
        state,
      ),
    );
    for (const item of wanted) {
      void requestWorkspaceFiles(
        WORKSPACE_FILES_OP.list,
        { sessionId, root: item.root, path: item.path },
        workspaceListOf,
      ).then((reply) => {
        if (!mounted.current || generation.current !== current) return;
        setTree((state) =>
          reply.ok
            ? withListed(state, { ...reply.value, root: item.root, path: item.path })
            : withDir(state, item.root, item.path, { phase: 'error', error: reply.error }),
        );
      });
    }
  }, [tree, roots, sessionId]);

  const rows = treeRows(tree, roots);
  const items = rows.filter((row) => row.kind !== 'note');
  const focused = items.some((row) => row.key === focusKey) ? focusKey : (items[0]?.key ?? '');

  useEffect(() => {
    if (focused === '') return;
    treeBox.current
      ?.querySelector(`#${CSS.escape(rowId(focused))}`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [focused]);

  const rootOf = (index: number): TreeRoot | undefined =>
    roots.find((root) => root.index === index);

  const toggle = (key: string, next: boolean) => {
    const { root, path } = splitTreeKey(key);
    setTree((state) => {
      const changed = setExpanded(state, root, path, next);
      // 读不了的那层收起时忘掉，再展开就重读一次。
      if (!next && state.dirs[key]?.phase === 'error') {
        const dirs = { ...changed.dirs };
        delete dirs[key];
        return { ...changed, dirs };
      }
      return changed;
    });
  };

  const activate = (row: TreeRow) => {
    setFocusKey(row.key);
    if (row.kind === 'note') return;
    if (row.kind === 'root' || row.entry.kind === 'dir') toggle(row.key, !row.expanded);
    else if (row.entry.kind === 'file') setOpen({ root: row.root, path: row.entry.path });
  };

  const refresh = () => {
    generation.current += 1;
    setTree((state) => ({ ...state, dirs: {} }));
  };

  const menuItems = (row: TreeRow): MenuItem[] => {
    if (row.kind === 'note') return [];
    const root = rootOf(row.root);
    if (root === undefined) return [];
    const path = row.kind === 'root' ? '' : row.entry.path;
    const folder = row.kind === 'root' || row.entry.kind === 'dir';
    const list: MenuItem[] = [];
    if (row.kind === 'entry' && row.entry.kind === 'file') {
      list.push({
        id: 'preview',
        label: '在预览里看',
        run: () => setOpen({ root: row.root, path }),
      });
    }
    if (row.kind === 'root' || row.entry.kind !== 'link') {
      list.push({
        id: 'add',
        label: '添加到会话',
        run: () => setNotice(addPathToSession(composer, sessionId, root, path, folder)),
      });
    }
    list.push({
      id: 'copy-path',
      label: '复制路径',
      run: () => void copyText(attachmentPath(root, path, false)).then(setNotice),
    });
    return list;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const row = rows.find((item) => item.key === focused);
    if (isMenuKey(event)) {
      event.preventDefault();
      const element = treeBox.current?.querySelector(`#${CSS.escape(rowId(focused))}`);
      if (row !== undefined && element) setMenu({ at: pointOf(element), row });
      return;
    }
    const move = treeMove(rows, focused, event.key);
    if (move.kind === 'none') return;
    event.preventDefault();
    if (move.kind === 'focus') setFocusKey(move.key);
    else if (move.kind === 'expand') toggle(move.key, true);
    else if (move.kind === 'collapse') toggle(move.key, false);
    else {
      const { root, path } = splitTreeKey(move.key);
      setOpen({ root, path });
    }
  };

  const onContextMenu = (event: MouseEvent, row: TreeRow) => {
    event.preventDefault();
    setFocusKey(row.key);
    setMenu({ at: { x: event.clientX, y: event.clientY }, row });
  };

  const openRoot = open === null ? undefined : rootOf(open.root);

  return (
    <section className="side-group" aria-label="工作区文件" data-kind="side-files">
      <h3 className="side-head">
        <span>文件</span>
        <button
          type="button"
          className="side-icon-btn"
          aria-label="重新读一遍文件"
          onClick={refresh}
        >
          <Icon name="refresh" small />
        </button>
      </h3>
      <ul
        ref={treeBox}
        id={TREE_ID}
        className="side-tree"
        role="tree"
        aria-label="工作区文件"
        tabIndex={0}
        aria-activedescendant={focused === '' ? undefined : rowId(focused)}
        onKeyDown={onKeyDown}
      >
        {rows.map((row) => {
          const indent = {
            paddingInlineStart: `calc(${String(row.depth - 1)} * var(--space-3) + var(--space-1))`,
          };
          if (row.kind === 'note') {
            return (
              <li
                key={row.key}
                role="none"
                className="side-tree-note"
                data-note={row.note}
                style={indent}
              >
                {row.text}
              </li>
            );
          }
          const isDir = row.kind === 'root' || row.entry.kind === 'dir';
          const name = row.kind === 'root' ? row.name : row.entry.name;
          return (
            <li
              key={row.key}
              id={rowId(row.key)}
              role="treeitem"
              aria-level={row.kind === 'root' ? 1 : row.depth}
              aria-expanded={isDir ? row.expanded : undefined}
              aria-selected={open !== null && treeKey(open.root, open.path) === row.key}
              aria-setsize={row.kind === 'entry' ? row.size : roots.length}
              aria-posinset={row.kind === 'entry' ? row.position : row.root + 1}
              aria-label={rowLabel(row)}
              className="side-tree-row"
              data-focused={row.key === focused ? 'true' : undefined}
              data-ignored={
                row.kind === 'entry' && (row.entry.ignored || row.entry.heavy) ? 'true' : undefined
              }
              data-kind={row.kind === 'root' ? 'root' : row.entry.kind}
              style={indent}
              onClick={() => activate(row)}
              onContextMenu={(event) => onContextMenu(event, row)}
            >
              <span className="side-tree-twisty" aria-hidden="true">
                {isDir ? <Icon name={row.expanded ? 'chevronDown' : 'chevronRight'} small /> : null}
              </span>
              <span className="side-tree-icon" aria-hidden="true">
                <Icon name={isDir ? 'folder' : 'file'} small />
              </span>
              <span className="side-tree-name">{name}</span>
            </li>
          );
        })}
      </ul>
      {notice !== '' ? (
        <p className="side-error" role="status">
          {notice}
        </p>
      ) : null}
      {open !== null && openRoot !== undefined ? (
        <FilePreview
          key={treeKey(open.root, open.path)}
          sessionId={sessionId}
          root={openRoot}
          path={open.path}
          onClose={() => {
            setOpen(null);
            treeBox.current?.focus();
          }}
          onNotice={setNotice}
        />
      ) : null}
      <SideMenu
        at={menu?.at ?? null}
        label={menu === null ? '' : `${rowLabel(menu.row)} 的操作`}
        items={menu === null ? [] : menuItems(menu.row)}
        onClose={() => setMenu(null)}
        returnFocus={treeBox.current}
      />
    </section>
  );
}

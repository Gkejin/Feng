/**
 * 右栏预览和审阅共用的只读行视图：左边行号，等宽字，差异里加上的行、删去的行才铺红绿底。
 * 能选几行：鼠标点一行、按住拖或 Shift 点另一行；键盘 ↑↓ 换行，Shift+↑↓ 扩选，Home、End 到头尾。
 * 右键、菜单键或 Shift+F10 出菜单（菜单项由用的地方给：添加到会话、加评论、复制）。
 * 读屏当一个可多选的列表：每行一项，带行号念。
 */
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import {
  LINE_VIEW_PAGE,
  lineNumberOf,
  selectionRange,
  type LineRow,
  type LineSelection,
} from './diff-rows';
import { isMenuKey, pointOf, SideMenu, type MenuItem, type MenuPoint } from './SideMenu';

const KIND_TEXT: Readonly<Record<LineRow['kind'], string>> = {
  text: '',
  same: '',
  added: '加上',
  removed: '删去',
  hunk: '',
};

function mark(row: LineRow): string {
  if (row.kind === 'added') return '+';
  if (row.kind === 'removed') return '−';
  return '';
}

function rowName(row: LineRow): string {
  if (row.kind === 'hunk') return `分段 ${row.text}`;
  const number = lineNumberOf(row);
  const head = [KIND_TEXT[row.kind], number === null ? '' : `第 ${String(number)} 行`]
    .filter((part) => part !== '')
    .join(' ');
  return row.text === '' ? `${head}，空行` : `${head}：${row.text}`;
}

export function LineView({
  rows,
  label,
  idPrefix,
  diff,
  menuItems,
  menuLabel,
}: {
  rows: readonly LineRow[];
  /** 读屏念的名字，例如「src/a.ts 的内容」。 */
  label: string;
  /** 行的 id 前缀：同一页上有两个行视图时不撞。 */
  idPrefix: string;
  /** 差异视图：行号两栏（旧、新）。 */
  diff: boolean;
  /** 按当前选中的几行给菜单项；选中为 null 表示什么都没选。 */
  menuItems: (selection: LineSelection | null) => readonly MenuItem[];
  menuLabel: string;
}) {
  const [shown, setShown] = useState(LINE_VIEW_PAGE);
  const [selection, setSelection] = useState<LineSelection | null>(null);
  const [menu, setMenu] = useState<MenuPoint | null>(null);
  const dragging = useRef(false);
  const box = useRef<HTMLDivElement | null>(null);

  // 换了内容（换文件、换范围）：从头显示、不留上一个的选中。
  useEffect(() => {
    setShown(LINE_VIEW_PAGE);
    setSelection(null);
  }, [rows]);

  useEffect(() => {
    const stop = () => {
      dragging.current = false;
    };
    window.addEventListener('mouseup', stop);
    return () => window.removeEventListener('mouseup', stop);
  }, []);

  const visible = rows.slice(0, shown);
  const range = selectionRange(selection);
  const cursor = selection?.focus ?? -1;
  const lineId = (index: number) => `${idPrefix}-line-${String(index)}`;

  useEffect(() => {
    if (cursor < 0) return;
    box.current
      ?.querySelector(`#${CSS.escape(`${idPrefix}-line-${String(cursor)}`)}`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [cursor, idPrefix]);

  const pick = (index: number, extend: boolean) => {
    setSelection((current) =>
      extend && current !== null
        ? { anchor: current.anchor, focus: index }
        : { anchor: index, focus: index },
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isMenuKey(event)) {
      event.preventDefault();
      const line =
        cursor >= 0 ? box.current?.querySelector(`#${CSS.escape(lineId(cursor))}`) : null;
      setMenu(pointOf(line ?? event.currentTarget));
      return;
    }
    const last = visible.length - 1;
    if (last < 0) return;
    let next: number;
    if (event.key === 'ArrowDown') next = Math.min(last, cursor + 1);
    else if (event.key === 'ArrowUp') next = Math.max(0, cursor < 0 ? 0 : cursor - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    else if (event.key === 'Escape' && selection !== null) {
      event.preventDefault();
      setSelection(null);
      return;
    } else return;
    event.preventDefault();
    pick(next, event.shiftKey);
  };

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const line = (event.target as Element).closest<HTMLElement>('[data-line]');
    const index = line === null ? -1 : Number(line.dataset['line']);
    // 在选中范围外右键：改成选中点的那一行，菜单对它说话。
    if (index >= 0 && (range === null || index < range[0] || index > range[1])) pick(index, false);
    setMenu({ x: event.clientX, y: event.clientY });
  };

  return (
    <div className="side-lines-wrap">
      <div
        ref={box}
        className="side-lines"
        data-diff={diff ? 'true' : 'false'}
        role="listbox"
        aria-multiselectable="true"
        aria-label={label}
        aria-activedescendant={cursor >= 0 ? lineId(cursor) : undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onContextMenu={onContextMenu}
      >
        {visible.map((row, index) => {
          const selected = range !== null && index >= range[0] && index <= range[1];
          return (
            <div
              key={index}
              id={lineId(index)}
              role="option"
              aria-selected={selected}
              aria-label={rowName(row)}
              className="side-line"
              data-kind={row.kind}
              data-line={index}
              data-cursor={index === cursor ? 'true' : undefined}
              onMouseDown={(event) => {
                if (event.button !== 0) return;
                dragging.current = true;
                pick(index, event.shiftKey);
              }}
              onMouseEnter={() => {
                if (dragging.current)
                  setSelection((current) =>
                    current === null ? current : { ...current, focus: index },
                  );
              }}
            >
              {diff ? <span className="side-line-no">{row.oldLine ?? ''}</span> : null}
              <span className="side-line-no">{row.kind === 'hunk' ? '' : (row.newLine ?? '')}</span>
              {diff ? (
                <span className="side-line-mark" aria-hidden="true">
                  {mark(row)}
                </span>
              ) : null}
              <span className="side-line-text">{row.text === '' ? ' ' : row.text}</span>
            </div>
          );
        })}
      </div>
      {rows.length > shown ? (
        <button
          type="button"
          className="side-more"
          onClick={() => setShown((value) => value + LINE_VIEW_PAGE)}
        >
          再显示 {Math.min(LINE_VIEW_PAGE, rows.length - shown)} 行（还有 {rows.length - shown} 行）
        </button>
      ) : null}
      <SideMenu
        at={menu}
        label={menuLabel}
        items={menuItems(selection)}
        onClose={() => setMenu(null)}
        returnFocus={box.current}
      />
    </div>
  );
}

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { Popover } from './preview/overlay';
import { NoticeBar } from './status/NoticeBar';
import { moveToIndex, movePluginEntry, sortPluginEntries, type MoveKind } from './sidebar-order';

/**
 * 左栏插件组能排顺序（插件中心规格 3.5）：按住拖、右键或 Shift+F10 出菜单、焦点在上面按 Alt+↑/↓。
 * 落点只在插件组里，拖到分隔线以下不出落点线、松手回原位；松手当场按新顺序显示并写设置，
 * 写不上排回原来的顺序，提示条写原因。必备组不经过这里，没有手柄、菜单和键位。
 */

export interface ReorderItem {
  readonly id: string;
  readonly label: string;
}

/** 拖动多远才算拖（像素）：小于它松手还是点开那一项。 */
const DRAG_THRESHOLD = 4;

/** 读屏念的那句：「「画布」移到第 2 位，插件组共 4 个」。 */
export function moveAnnouncement(label: string, position: number, total: number): string {
  return `「${label}」移到第 ${String(position)} 位，插件组共 ${String(total)} 个`;
}

/** 到顶、到底再挪时念的那句。 */
export function edgeAnnouncement(kind: MoveKind): string {
  return kind === 'up' || kind === 'top' ? '已经在插件组最上面' : '已经在插件组最下面';
}

/** Alt+↑/↓ 对应的挪法；别的键不认。 */
export function keyMove(event: {
  readonly key: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
}): MoveKind | null {
  if (!event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return null;
  if (event.key === 'ArrowUp') return 'up';
  if (event.key === 'ArrowDown') return 'down';
  return null;
}

/**
 * 指针在哪个缝上：0 是第一项上面，n 是最后一项下面；指针过了分隔线（到了必备组那边）回 null。
 * 每项按自己的上下沿算中线，过了中线就算在它下面。
 */
export function dropGap(
  pointerY: number,
  rows: readonly { readonly top: number; readonly bottom: number }[],
  dividerTop: number | null,
): number | null {
  if (dividerTop !== null && pointerY >= dividerTop) return null;
  return rows.filter((row) => pointerY > (row.top + row.bottom) / 2).length;
}

/** 缝换成挪完以后的位置：缝在原位下面的，因为自己被拿走，要少算一位。 */
export function gapToIndex(from: number, gap: number): number {
  return gap > from ? gap - 1 : gap;
}

/** 写顺序：先按新顺序显示，写不上排回原来的并报原因。 */
export async function commitOrder(options: {
  readonly previous: readonly string[] | null;
  readonly next: readonly string[];
  readonly save: (next: readonly string[]) => Promise<void>;
  readonly show: (order: readonly string[] | null) => void;
  readonly fail: (text: string) => void;
}): Promise<boolean> {
  options.show(options.next);
  try {
    await options.save(options.next);
    return true;
  } catch (cause: unknown) {
    options.show(options.previous);
    const reason = cause instanceof Error ? cause.message : String(cause);
    options.fail(`左栏顺序没存上：${reason.trim() === '' ? '设置没写进去' : reason.trim()}`);
    return false;
  }
}

/** 插件组每一项现在的上下沿。 */
function rowsOf(list: HTMLUListElement | null): { top: number; bottom: number }[] {
  return [...(list?.querySelectorAll<HTMLElement>(':scope > li') ?? [])].map((row) => {
    const rect = row.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom };
  });
}

/** 分隔线的上沿：过了它就到了必备组那边。 */
function dividerTopOf(list: HTMLUListElement | null): number | null {
  const divider = list?.parentElement?.querySelector('.side-foot-divider');
  return divider === null || divider === undefined ? null : divider.getBoundingClientRect().top;
}

interface DragState {
  readonly id: string;
  readonly pointerId: number;
  readonly startY: number;
  readonly offsetY: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
  readonly active: boolean;
  readonly y: number;
  readonly gap: number | null;
}

const MENU_ITEMS: readonly {
  readonly kind: MoveKind;
  readonly label: string;
  readonly key?: string;
}[] = [
  { kind: 'up', label: '上移', key: 'Alt+↑' },
  { kind: 'down', label: '下移', key: 'Alt+↓' },
  { kind: 'top', label: '移到插件组最上面' },
  { kind: 'bottom', label: '移到插件组最下面' },
];

const MENU_STEPS: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 };

/** 菜单里上下键、Home、End 在能用的几项之间挪焦点。 */
function moveMenuFocus(event: KeyboardEvent<HTMLDivElement>): void {
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'),
  ];
  const at = items.findIndex((item) => item === document.activeElement);
  const step = MENU_STEPS[event.key];
  let next: number;
  if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = items.length - 1;
  else if (step === undefined) return;
  else if (at < 0) next = step > 0 ? 0 : items.length - 1;
  else next = (at + step + items.length) % items.length;
  event.preventDefault();
  items[next]?.focus();
}

export function SideFootReorder<T extends ReorderItem>({
  items,
  order,
  save,
  renderItem,
}: {
  /** 插件组现在显示的几项，已经按顺序排好。 */
  readonly items: readonly T[];
  /** 设置里存的整份顺序（含关着的插件）。 */
  readonly order: readonly string[];
  readonly save: (next: readonly string[]) => Promise<void>;
  readonly renderItem: (item: T) => ReactNode;
}) {
  // 写盘回来前先按新顺序显示；设置推来新顺序就以它为准。
  const [local, setLocal] = useState<readonly string[] | null>(null);
  const orderKey = order.join('\n');
  useEffect(() => setLocal(null), [orderKey]);
  const shown = useMemo(
    () => (local === null ? items : sortPluginEntries(items, local)),
    [items, local],
  );
  const [announce, setAnnounce] = useState('');
  const [failure, setFailure] = useState('');
  const [menuFor, setMenuFor] = useState('');
  const [drag, setDrag] = useState<DragState | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const buttons = useRef(new Map<string, HTMLElement>());
  const refocus = useRef('');
  const suppressClick = useRef(false);

  // 挪完以后焦点回到挪动的那一项：DOM 换位会让它丢焦点。
  useEffect(() => {
    if (refocus.current === '') return;
    buttons.current.get(refocus.current)?.focus();
    refocus.current = '';
  });

  const apply = useCallback(
    (id: string, next: readonly string[] | null, focus: boolean): void => {
      if (next === null) return;
      const item = shown.find((entry) => entry.id === id);
      const visible = next.filter((entry) => shown.some((row) => row.id === entry));
      if (item !== undefined) {
        setAnnounce(moveAnnouncement(item.label, visible.indexOf(id) + 1, visible.length));
      }
      if (focus) refocus.current = id;
      setFailure('');
      void commitOrder({
        previous: local,
        next,
        save,
        show: setLocal,
        fail: setFailure,
      });
    },
    [shown, local, save],
  );

  const move = useCallback(
    (id: string, kind: MoveKind, focus: boolean): void => {
      const next = movePluginEntry(
        shown.map((item) => item.id),
        local ?? order,
        id,
        kind,
      );
      if (next === null) {
        setAnnounce(edgeAnnouncement(kind));
        return;
      }
      apply(id, next, focus);
    },
    [shown, local, order, apply],
  );

  // 拖拽：按下记起点，挪过门槛才算拖；拖着时算落点缝，松手按缝换位，Esc 取消。

  useEffect(() => {
    if (drag === null) return undefined;
    const onMove = (event: globalThis.PointerEvent): void => {
      if (event.pointerId !== drag.pointerId) return;
      const active = drag.active || Math.abs(event.clientY - drag.startY) > DRAG_THRESHOLD;
      setDrag({
        ...drag,
        active,
        y: event.clientY,
        gap: active
          ? dropGap(event.clientY, rowsOf(listRef.current), dividerTopOf(listRef.current))
          : null,
      });
    };
    const onUp = (event: globalThis.PointerEvent): void => {
      if (event.pointerId !== drag.pointerId) return;
      setDrag(null);
      if (!drag.active) return;
      suppressClick.current = true;
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 0);
      if (drag.gap === null) return;
      const ids = shown.map((item) => item.id);
      const from = ids.indexOf(drag.id);
      apply(drag.id, moveToIndex(ids, local ?? order, drag.id, gapToIndex(from, drag.gap)), true);
    };
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (drag.active) {
        suppressClick.current = true;
        window.setTimeout(() => {
          suppressClick.current = false;
        }, 0);
      }
      setDrag(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [drag, shown, local, order, apply]);

  const startDrag = (id: string, event: PointerEvent<HTMLLIElement>): void => {
    if (event.button !== 0 || menuFor !== '') return;
    const rect = event.currentTarget.getBoundingClientRect();
    setDrag({
      id,
      pointerId: event.pointerId,
      startY: event.clientY,
      offsetY: event.clientY - rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      active: false,
      y: event.clientY,
      gap: null,
    });
  };

  const dragging = drag?.active === true ? drag : null;
  const rows = dragging === null ? [] : rowsOf(listRef.current);
  const listTop = listRef.current?.getBoundingClientRect().top ?? 0;
  const gap = dragging?.gap ?? null;
  const lineTop =
    gap === null || rows.length === 0
      ? null
      : (gap >= rows.length ? (rows[rows.length - 1]?.bottom ?? 0) : (rows[gap]?.top ?? 0)) -
        listTop;
  const draggedItem = dragging === null ? undefined : shown.find((item) => item.id === dragging.id);

  return (
    <>
      <ul
        ref={listRef}
        className={'side-foot-list side-foot-reorder' + (dragging === null ? '' : ' is-dragging')}
        role="list"
        aria-label="插件入口"
      >
        {shown.map((item, index) => {
          const placeholder = dragging?.id === item.id;
          return (
            <li
              key={item.id}
              role="listitem"
              data-entry-id={item.id}
              className={placeholder ? 'is-placeholder' : undefined}
              onPointerDown={(event) => startDrag(item.id, event)}
              onClickCapture={(event) => {
                if (!suppressClick.current) return;
                event.preventDefault();
                event.stopPropagation();
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                setDrag(null);
                setMenuFor(item.id);
              }}
              onKeyDown={(event) => {
                const kind = keyMove(event);
                if (kind !== null) {
                  event.preventDefault();
                  move(item.id, kind, true);
                  return;
                }
                if (event.shiftKey && event.key === 'F10') {
                  event.preventDefault();
                  setMenuFor(item.id);
                }
              }}
            >
              <span className="side-foot-handle" aria-hidden="true" />
              <Popover.Root
                open={menuFor === item.id}
                onOpenChange={(open) => {
                  if (!open) setMenuFor('');
                }}
              >
                <Popover.Anchor asChild>
                  <div
                    className="side-foot-anchor"
                    ref={(element) => {
                      const button = element?.querySelector<HTMLElement>('button') ?? null;
                      if (button === null) buttons.current.delete(item.id);
                      else buttons.current.set(item.id, button);
                    }}
                  >
                    {renderItem(item)}
                  </div>
                </Popover.Anchor>
                <Popover.Portal>
                  <Popover.Content
                    className="popover path-menu"
                    role="menu"
                    aria-label={`排「${item.label}」的位置`}
                    side="right"
                    align="start"
                    sideOffset={4}
                    collisionPadding={16}
                    onKeyDown={moveMenuFocus}
                    onCloseAutoFocus={(event) => {
                      event.preventDefault();
                      buttons.current.get(item.id)?.focus();
                    }}
                  >
                    {MENU_ITEMS.map((entry) => {
                      const blocked =
                        entry.kind === 'up' || entry.kind === 'top'
                          ? index === 0
                          : index === shown.length - 1;
                      return (
                        <button
                          key={entry.kind}
                          type="button"
                          role="menuitem"
                          className="path-menu-item side-foot-menu-item"
                          disabled={blocked}
                          aria-keyshortcuts={
                            entry.key === undefined
                              ? undefined
                              : entry.kind === 'up'
                                ? 'Alt+ArrowUp'
                                : 'Alt+ArrowDown'
                          }
                          onClick={() => {
                            setMenuFor('');
                            move(item.id, entry.kind, true);
                          }}
                        >
                          <span>{entry.label}</span>
                          {entry.key === undefined ? null : (
                            <span className="side-foot-menu-key">{entry.key}</span>
                          )}
                        </button>
                      );
                    })}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </li>
          );
        })}
        {lineTop === null ? null : (
          <span className="side-foot-drop-line" aria-hidden="true" style={{ top: lineTop - 1 }} />
        )}
      </ul>
      {dragging === null || draggedItem === undefined ? null : (
        <div
          className="side-foot-ghost"
          aria-hidden="true"
          inert
          style={{
            left: dragging.left,
            top: dragging.y - dragging.offsetY,
            width: dragging.width,
            height: dragging.height,
          }}
        >
          {renderItem(draggedItem)}
        </div>
      )}
      <p className="side-foot-announce" role="status">
        {announce}
      </p>
      {failure === '' ? null : (
        <NoticeBar text={failure} tone="danger" role="alert" onClose={() => setFailure('')} />
      )}
    </>
  );
}

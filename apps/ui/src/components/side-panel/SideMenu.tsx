/**
 * 右栏文件树、预览、审阅共用的右键菜单：在点的位置（或键盘打开时那一行下面）浮出几项。
 * 和点得开的路径（kit/path-link.tsx）同一种样子和键位：↑↓、Home、End 换项，Esc 关，关上焦点回打开它的地方。
 */
import { type KeyboardEvent } from 'react';
import { Popover } from '../preview/overlay';

export interface MenuItem {
  readonly id: string;
  readonly label: string;
  readonly run: () => void;
}

/** 菜单开在哪：窗口里的坐标。 */
export interface MenuPoint {
  readonly x: number;
  readonly y: number;
}

/** 键盘打开菜单时用那一行的左下角。 */
export function pointOf(element: Element): MenuPoint {
  const box = element.getBoundingClientRect();
  return { x: box.left, y: box.bottom };
}

/** 这个按键是不是「打开菜单」：菜单键或 Shift+F10。 */
export function isMenuKey(event: { key: string; shiftKey: boolean }): boolean {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
}

const STEPS: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 };

function moveFocus(event: KeyboardEvent<HTMLDivElement>): void {
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const at = items.findIndex((item) => item === document.activeElement);
  const step = STEPS[event.key];
  let next: number;
  if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = items.length - 1;
  else if (step === undefined) return;
  else if (at < 0) next = step > 0 ? 0 : items.length - 1;
  else next = (at + step + items.length) % items.length;
  event.preventDefault();
  items[next]?.focus();
}

export function SideMenu({
  at,
  label,
  items,
  onClose,
  returnFocus,
}: {
  at: MenuPoint | null;
  /** 读屏念的菜单名：对哪个文件、哪几行。 */
  label: string;
  items: readonly MenuItem[];
  onClose: () => void;
  /** 关上后焦点回哪：打开菜单的那一行或那块。 */
  returnFocus?: HTMLElement | null;
}) {
  const open = at !== null && items.length > 0;
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Popover.Anchor asChild>
        <span
          className="side-menu-anchor"
          aria-hidden="true"
          style={{ left: at?.x ?? 0, top: at?.y ?? 0 }}
        />
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          className="popover path-menu"
          role="menu"
          aria-label={label}
          side="bottom"
          align="start"
          sideOffset={2}
          collisionPadding={16}
          onKeyDown={moveFocus}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (returnFocus?.isConnected === true) returnFocus.focus();
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            const target = event.currentTarget as HTMLElement | null;
            target?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
          }}
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              className="path-menu-item"
              onClick={() => {
                onClose();
                item.run();
              }}
            >
              {item.label}
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** 复制到剪贴板；成功回空串，不成回给人看的话。 */
export async function copyText(text: string): Promise<string> {
  try {
    await navigator.clipboard.writeText(text);
    return '';
  } catch {
    return '没复制成：剪贴板这会儿用不了，再试一次';
  }
}

import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { Popover } from '../../components/preview/overlay';
import {
  isAbsoluteLocalPath,
  openLocalPath,
  openPreview,
  openWithDefaultApp,
  previewKindOf,
  revealLocalPath,
} from '../../components/preview/store';

const STEPS: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 };

/** 菜单里上下键、Home、End 在几项之间挪焦点（WAI-ARIA 菜单的键位）。 */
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

/** 相对路径点不开的原因，悬停时写在路径下面。 */
export const RELATIVE_HINT = '不知道相对哪个文件夹，点不开';

/** 「放进画布」发的窗口事件：画布插件接住（plugins/canvas/client/ui/place-request.ts 同一个字）；画布没开就没人接。 */
export const PLACE_IN_CANVAS_EVENT = 'feng-place-in-canvas';

/** 画布认的图片扩展名，和外壳 canvas-import.ts 同一份。 */
const CANVAS_IMAGE = /\.(?:png|jpe?g|webp|gif|svg)$/iu;

/** 路径是不是能放进画布的图片。 */
export function canPlaceInCanvas(path: string): boolean {
  return CANVAS_IMAGE.test(path.trim());
}

function placeInCanvas(path: string): void {
  window.dispatchEvent(new CustomEvent(PLACE_IN_CANVAS_EVENT, { detail: { path } }));
}

/**
 * 点得开的本机路径（规格 01 第 92 行）：单击能预览的进预览，别的交默认程序，能直接执行的类型只在文件夹里显示；
 * 右键、菜单键或 Shift+F10 出菜单：在预览里看、（图片才有）放进画布、打开、在文件夹中显示、复制路径。相对路径不知道相对谁，只显示、不能点。
 */
export function PathLink({
  path,
  className,
  children,
}: {
  path: string;
  className?: string;
  children: ReactNode;
}) {
  const [menu, setMenu] = useState(false);
  if (!isAbsoluteLocalPath(path)) {
    return (
      <span
        className={className}
        title={`${path}
${RELATIVE_HINT}`}
        data-relative-path=""
      >
        {children}
      </span>
    );
  }
  const choose = (action: () => void) => () => {
    setMenu(false);
    action();
  };
  return (
    <Popover.Root open={menu} onOpenChange={setMenu}>
      <Popover.Anchor asChild>
        <button
          type="button"
          className={className}
          title={path}
          aria-haspopup="menu"
          aria-expanded={menu}
          onClick={() => openLocalPath(path)}
          onContextMenu={(event) => {
            event.preventDefault();
            setMenu(true);
          }}
          onKeyDown={(event) => {
            if (event.shiftKey && event.key === 'F10') {
              event.preventDefault();
              setMenu(true);
            }
          }}
        >
          {children}
        </button>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          className="popover path-menu"
          role="menu"
          aria-label={path}
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={16}
          onKeyDown={moveFocus}
        >
          {previewKindOf(path) !== null && (
            <button
              type="button"
              role="menuitem"
              className="path-menu-item"
              onClick={choose(() => openPreview(path))}
            >
              在预览里看
            </button>
          )}
          {canPlaceInCanvas(path) && (
            <button
              type="button"
              role="menuitem"
              className="path-menu-item"
              onClick={choose(() => placeInCanvas(path))}
            >
              放进画布
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="path-menu-item"
            onClick={choose(() => openWithDefaultApp(path))}
          >
            打开
          </button>
          <button
            type="button"
            role="menuitem"
            className="path-menu-item"
            onClick={choose(() => revealLocalPath(path))}
          >
            在文件夹中显示
          </button>
          <button
            type="button"
            role="menuitem"
            className="path-menu-item"
            onClick={choose(() => void navigator.clipboard?.writeText(path).catch(() => undefined))}
          >
            复制位置
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

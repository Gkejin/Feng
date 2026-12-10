/**
 * 共用的浮层入口：宿主的 Popover / Dialog 都从这里出去，Root 一开一关自动记一层，
 * 预览窗格据此把原生视图换成快照；插件照旧写 Popover.Root / Dialog.Root，不用知道预览存在。
 */
import {
  forwardRef,
  useEffect,
  useState,
  type ComponentProps,
  type ComponentRef,
  type RefObject,
} from 'react';
import { Dialog as RadixDialog, Popover as RadixPopover } from 'radix-ui';
import { useOverlayLayer } from './overlay-layers';

type PopoverRootProps = ComponentProps<typeof RadixPopover.Root>;
type DialogRootProps = ComponentProps<typeof RadixDialog.Root>;
type DialogContentProps = ComponentProps<typeof RadixDialog.Content>;

/** 能接回焦点的东西：页面上的元素；单测里换成假的。 */
export interface FocusReturn {
  readonly isConnected: boolean;
  focus(options?: FocusOptions): void;
}

/** 打开者已经卸下时退到这里：当前对话的输入框（随手问快捷键聚焦的也是它）。 */
export const COMPOSER_SELECTOR = '.aui-composer-input';
/** 命令面板交过来的打开者多久内算数：执行命令到对话框挂上只是一瞬间，过了就不认。 */
export const HANDED_OPENER_MS = 1000;

let handed: { readonly target: FocusReturn; readonly at: number } | null = null;

/**
 * 命令面板执行命令时调：面板一收，焦点没处可去；紧接着打开的对话框、设置页（撤回中心之类）
 * 认这个「打开面板前的焦点」当打开者，关上时还回去。
 */
export function handOffFocusReturn(target: FocusReturn | null, now: number = Date.now()): void {
  handed = target === null ? null : { target, at: now };
}

/**
 * 打开那一刻记下的打开者：刚从命令面板交过来、还在页面上的优先；
 * 否则用当时的焦点，焦点落在页面本身（body）不算打开者。
 */
export function pickOpener(
  active: FocusReturn | null,
  body: unknown,
  now: number = Date.now(),
): FocusReturn | null {
  if (handed !== null && now - handed.at <= HANDED_OPENER_MS && handed.target.isConnected) {
    return handed.target;
  }
  return active === null || active === body ? null : active;
}

/** 关上时焦点还给谁：打开者还在就还它；已经卸下就退到当前对话的输入框；都没有就不动。 */
export function focusReturnTarget(
  opener: FocusReturn | null,
  composer: FocusReturn | null,
): FocusReturn | null {
  if (opener?.isConnected === true) return opener;
  return composer?.isConnected === true ? composer : null;
}

/** 浏览器里这一刻的打开者（给 useState 当初值）。 */
export function currentOpener(): FocusReturn | null {
  const active = document.activeElement;
  return pickOpener(active instanceof HTMLElement ? active : null, document.body);
}

/** 焦点落在页面本身（关掉的那层把焦点带走了）才还：给打开者，打开者没了给当前对话的输入框；别处接走了不抢。 */
export function returnFocusIfLost(opener: FocusReturn | null): void {
  const active = document.activeElement;
  if (active !== null && active !== document.body) return;
  focusReturnTarget(opener, document.querySelector<HTMLElement>(COMPOSER_SELECTOR))?.focus();
}

/**
 * 焦点从整页浮层里跑到背后时往哪拉：Shift+Tab 出了第一项（跑到前面）回最后一项，
 * Tab 出了最后一项（跑到后面）回第一项，从浮层外面落到背后的给默认落点。
 */
export type FenceEscape = 'before' | 'after' | 'outside';

export function fenceTarget(escape: FenceEscape): 'last' | 'first' | 'default' {
  return escape === 'before' ? 'last' : escape === 'after' ? 'first' : 'default';
}

const TAB_STOPS = 'a[href], button, input, select, textarea, summary, [tabindex]';

/** 这一层里按 Tab 走得到的：看得见、没禁用、tabIndex 不是负的。 */
function tabStops(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(TAB_STOPS)).filter(
    (element) =>
      element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length > 0,
  );
}

/**
 * 直接画在窗口里、不走传送门的整页浮层（设置页）用：焦点不往背后跑。
 * 背后指同一个窗口容器里、浮层以外、allowSelector（标题栏）以外的地方；
 * 挂在 body 下的弹出层（命令面板、下拉、确认框）不拦。
 */
/**
 * 整页浮层这时有没有被别的层盖住：取它正中那一点最上面的元素，不在它里面就算盖住
 * （记忆页、命令面板叠在设置页上）。盖住时焦点去上面那层是对的，围栏不往回拉。
 * 每次焦点移出时现算，不缓存：上层随时会开会关。
 */
export function isCovered(root: HTMLElement): boolean {
  if (typeof document.elementFromPoint !== 'function') return false;
  const rect = root.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return false;
  const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return top !== null && !root.contains(top);
}

export function useFocusFence(
  rootRef: RefObject<HTMLElement | null>,
  fallbackRef: RefObject<HTMLElement | null>,
  allowSelector: string,
): void {
  useEffect(() => {
    const root = rootRef.current;
    const scope = root?.parentElement ?? null;
    if (root === null || scope === null) return undefined;
    const onFocusIn = (event: FocusEvent): void => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || root.contains(target) || !scope.contains(target)) {
        return;
      }
      if (target.closest(allowSelector) !== null) return;
      if (isCovered(root)) return;
      const from = event.relatedTarget;
      const escape: FenceEscape =
        from instanceof Node && root.contains(from)
          ? (root.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_PRECEDING) !== 0
            ? 'before'
            : 'after'
          : 'outside';
      const stops = tabStops(root);
      const side = fenceTarget(escape);
      const next =
        side === 'last'
          ? stops[stops.length - 1]
          : side === 'first'
            ? stops[0]
            : (fallbackRef.current ?? stops[0]);
      next?.focus();
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [rootRef, fallbackRef, allowSelector]);
}

/** 整页浮层（设置页）一打开焦点给 initialRef；关上时焦点丢了还给打开者，打开者没了给当前对话的输入框。 */
export function useOpenerFocus(initialRef: RefObject<HTMLElement | null>): void {
  const [opener] = useState(currentOpener);
  useEffect(() => {
    initialRef.current?.focus({ preventScroll: true });
    return () => {
      window.setTimeout(() => returnFocusIfLost(opener), 0);
    };
  }, [initialRef, opener]);
}

/**
 * 受控与非受控两种写法都照原样支持：open 传了听外面的，没传自己记，
 * 但不管哪种，开合都会走到 onOpenChange，记层的时机与真实显示一致。
 */
function TrackedPopoverRoot({ open, defaultOpen, onOpenChange, ...rest }: PopoverRootProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultOpen === true);
  const isOpen = open ?? uncontrolled;
  useOverlayLayer(isOpen);
  return (
    <RadixPopover.Root
      {...rest}
      open={isOpen}
      onOpenChange={(next) => {
        setUncontrolled(next);
        onOpenChange?.(next);
      }}
    />
  );
}

function TrackedDialogRoot({ open, defaultOpen, onOpenChange, ...rest }: DialogRootProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultOpen === true);
  const isOpen = open ?? uncontrolled;
  useOverlayLayer(isOpen);
  return (
    <RadixDialog.Root
      {...rest}
      open={isOpen}
      onOpenChange={(next) => {
        setUncontrolled(next);
        onOpenChange?.(next);
      }}
    />
  );
}

/**
 * 关上后焦点回到打开前的地方（规格 6.2：关闭后焦点回到触发按钮）。Radix 只把焦点还给 Dialog.Trigger，
 * 靠状态开关、不用 Trigger 的对话框关上后焦点掉到页面上。这里记下打开那一刻的焦点，关上时焦点丢了才还回去：
 * 别处已经接走焦点就不抢；自己管焦点的（命令面板）在 onCloseAutoFocus 里 preventDefault，这里就不管。
 * 从命令面板执行命令打开的（撤回中心之类），打开者认面板交过来的那个；打开者已经卸下，退到当前对话的输入框。
 */
const TrackedDialogContent = forwardRef<
  ComponentRef<typeof RadixDialog.Content>,
  DialogContentProps
>(function TrackedDialogContent({ onCloseAutoFocus, ...rest }, ref) {
  const [opener] = useState(currentOpener);
  return (
    <RadixDialog.Content
      ref={ref}
      {...rest}
      onCloseAutoFocus={(event) => {
        onCloseAutoFocus?.(event);
        if (event.defaultPrevented) return;
        const active = document.activeElement;
        if (active !== null && active !== document.body) return;
        if (opener?.isConnected === true) {
          event.preventDefault();
          opener.focus();
          return;
        }
        // 打开者没了：先让 Radix 照常还给触发按钮；还是落在页面本身，再退到当前对话的输入框。
        window.setTimeout(() => returnFocusIfLost(null), 0);
      }}
    />
  );
});

export const Popover = { ...RadixPopover, Root: TrackedPopoverRoot };
export const Dialog = { ...RadixDialog, Root: TrackedDialogRoot, Content: TrackedDialogContent };

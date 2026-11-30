/**
 * 共用的浮层入口：宿主的 Popover / Dialog 都从这里出去，Root 一开一关自动记一层，
 * 预览窗格据此把原生视图换成快照；插件照旧写 Popover.Root / Dialog.Root，不用知道预览存在。
 */
import { forwardRef, useState, type ComponentProps, type ComponentRef } from 'react';
import { Dialog as RadixDialog, Popover as RadixPopover } from 'radix-ui';
import { useOverlayLayer } from './overlay-layers';

type PopoverRootProps = ComponentProps<typeof RadixPopover.Root>;
type DialogRootProps = ComponentProps<typeof RadixDialog.Root>;
type DialogContentProps = ComponentProps<typeof RadixDialog.Content>;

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
 */
const TrackedDialogContent = forwardRef<
  ComponentRef<typeof RadixDialog.Content>,
  DialogContentProps
>(function TrackedDialogContent({ onCloseAutoFocus, ...rest }, ref) {
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  return (
    <RadixDialog.Content
      ref={ref}
      {...rest}
      onCloseAutoFocus={(event) => {
        onCloseAutoFocus?.(event);
        if (event.defaultPrevented || opener?.isConnected !== true) return;
        const active = document.activeElement;
        if (active !== null && active !== document.body) return;
        event.preventDefault();
        opener.focus();
      }}
    />
  );
});

export const Popover = { ...RadixPopover, Root: TrackedPopoverRoot };
export const Dialog = { ...RadixDialog, Root: TrackedDialogRoot, Content: TrackedDialogContent };

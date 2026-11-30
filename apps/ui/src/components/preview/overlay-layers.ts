/**
 * S26 预览窗格与浮层的协作：原生视图永远画在界面上层，浮层要压在它上面就得先让原生视图让位。
 * 谁开着记在「层」这个计数里（收件箱、用量、菜单、对话框、中档抽屉、以后的命令面板都算一层），
 * 计数大于零时预览窗格把原生视图藏起来、换成它自己那张快照，计数回到零再放回来。
 * 记账放在共用入口上（宿主的 Popover/Dialog 与抽屉），各处不用单独接预览。
 */
import { useEffect, useSyncExternalStore } from 'react';

let layers = 0;
const listeners = new Set<(open: boolean) => void>();

export function overlayLayers(): number {
  return layers;
}

export function isOverlayOpen(): boolean {
  return layers > 0;
}

function publish(): void {
  const open = layers > 0;
  for (const listener of listeners) {
    listener(open);
  }
}

/** 一层浮层开了：计数加一，预览开始让位。 */
export function pushOverlayLayer(): void {
  layers += 1;
  publish();
}

/** 一层浮层关了：计数减一，减到零预览回来。多算了一层也不会变成负数。 */
export function popOverlayLayer(): void {
  layers = Math.max(0, layers - 1);
  publish();
}

export function subscribeOverlayLayers(listener: (open: boolean) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 浮层组件用：这一层开着时占一层，卸载或关上就退掉（含 React 严格模式下的重复挂载）。 */
export function useOverlayLayer(open: boolean | undefined): void {
  useEffect(() => {
    if (open !== true) {
      return;
    }
    pushOverlayLayer();
    return () => popOverlayLayer();
  }, [open]);
}

/**
 * 预览窗格用：现在有没有浮层压在上面。
 * 用 useSyncExternalStore 读：从命令面板打开预览时，窗格挂上和面板关上在同一次提交里，
 * 面板退层的通知发在窗格订阅之前；先读后订阅的写法会漏掉这次通知，窗格一直以为有浮层，
 * 原生视图藏着不放回来（S26c6c 查明）。它订阅后会再读一次当前值，不会漏。
 */
export function useOverlayOpen(): boolean {
  return useSyncExternalStore(subscribeOverlayLayers, isOverlayOpen, isOverlayOpen);
}

/** 单测收尾用：把计数和订阅清干净。 */
export function resetOverlayLayers(): void {
  layers = 0;
  listeners.clear();
}

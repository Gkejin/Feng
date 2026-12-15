/**
 * 对话容量要不要常驻在右栏：平时只在对话头上一个小按钮（带用量比例），点开看明细；
 * 在明细里勾了「常驻显示」，右栏就一直摆着那一块。只是这台电脑上界面的偏好，存在本机，不进设置文件。
 */
import { createStore, useStore } from '@host';

const KEY = 'feng.context-capacity.pinned';

function readPinned(): boolean {
  try {
    return window.localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

const pinStore = createStore<{ readonly pinned: boolean }>(() => ({
  pinned: typeof window === 'undefined' ? false : readPinned(),
}));

export function useContextPinned(): boolean {
  return useStore(pinStore, (state) => state.pinned);
}

export function setContextPinned(pinned: boolean): void {
  pinStore.setState({ pinned });
  try {
    if (pinned) window.localStorage.setItem(KEY, '1');
    else window.localStorage.removeItem(KEY);
  } catch {
    // 存不下就只在这次打开里算数
  }
}

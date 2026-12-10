/**
 * 对话里图片路径「放进画布」的那一下（画布参考包第 5 节第二处）：
 * 路径菜单发窗口事件，画布插件接住记成一件待放的事、打开画布整页；画布页落到最近打开的那张（没有就新建「未命名画布」），
 * 板子读好后按路径拷进素材、摆在视野正中，页顶说「已放进「画布名」」。
 */
import type { PluginHost } from '@host';

/** 路径菜单发的窗口事件名；和 apps/ui/src/host/kit/path-link.tsx 的 PLACE_IN_CANVAS_EVENT 同一个字（单测核对）。 */
export const PLACE_IN_CANVAS_EVENT = 'feng-place-in-canvas';

/** 画布清单是空的时新建的那一张。 */
export const UNTITLED_CANVAS = '未命名画布';

/** 记最近打开的是哪张画布：存在这台电脑的界面存储里，重开风还记得，换电脑不带过去。 */
const LAST_OPENED_KEY = 'feng.canvas.lastOpened';

export interface PlaceRequest {
  readonly path: string;
  /** 同一路径连放两次也算两件。 */
  readonly seq: number;
}

let pending: PlaceRequest | null = null;
let seq = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribePlace(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function pendingPlace(): PlaceRequest | null {
  return pending;
}

/** 记下一件要放的图；只留最新的一件，前一件还没放就被替掉。 */
export function requestPlace(path: string): PlaceRequest {
  seq += 1;
  pending = { path, seq };
  emit();
  return pending;
}

/** 放完（或放不了）把这件收掉；已经换成新的一件就不动。 */
export function finishPlace(done: PlaceRequest): void {
  if (pending?.seq !== done.seq) return;
  pending = null;
  emit();
}

export function readLastOpened(): string {
  try {
    return window.localStorage.getItem(LAST_OPENED_KEY) ?? '';
  } catch {
    return '';
  }
}

export function writeLastOpened(name: string): void {
  try {
    window.localStorage.setItem(LAST_OPENED_KEY, name);
  } catch {
    // 记不下只是下次落到清单第一张
  }
}

/** 放进哪张：最近打开的那张还在就是它，否则清单第一张，清单空了返回空串（要新建）。 */
export function placeTarget(names: readonly string[], lastOpened: string): string {
  if (lastOpened !== '' && names.includes(lastOpened)) return lastOpened;
  return names[0] ?? '';
}

/** 插件装上时接路径菜单的窗口事件和别的插件的跳转请求；都是记一件待放的事再打开画布整页。 */
export function listenPlaceRequests(host: PluginHost): () => void {
  const place = (path: unknown): void => {
    if (typeof path !== 'string' || path === '') return;
    requestPlace(path);
    host.layout.openPage('main');
  };
  const onEvent = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail;
    place(typeof detail === 'object' && detail !== null ? (detail as { path?: unknown }).path : '');
  };
  window.addEventListener(PLACE_IN_CANVAS_EVENT, onEvent);
  const offNav = host.navigation.handle('canvas', (params) => place(params.path));
  return () => {
    window.removeEventListener(PLACE_IN_CANVAS_EVENT, onEvent);
    offNav();
  };
}

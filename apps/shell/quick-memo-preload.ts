/**
 * 随手记速记小窗和悬浮按钮的专属预加载：只开这几样，页面拿不到 ipcRenderer 本身，也够不着主窗口那套通道。
 * 沙箱化 preload 只能 require electron：通道名在此照抄 src/quick-memo-window.ts，单测逐项对账。
 */
import { contextBridge, ipcRenderer } from 'electron';

const INVOKE_CHANNEL = 'quick-memo:invoke';
const FLOAT_CHANNEL = 'quick-memo:float';
const OPEN_CHANNEL = 'quick-memo:open';
const SOURCE_CHANNEL = 'quick-memo:source';
const PINNED_CHANNEL = 'quick-memo:pinned';

type InvokeResult =
  | { readonly ok: true; readonly id?: string; readonly thumb?: string }
  | { readonly ok: false; readonly error: string };

interface OpenMessage {
  readonly seq: number;
  readonly fresh: boolean;
  /** 老外壳不带；带了小窗图钉按钮按它显示。 */
  readonly pinned?: boolean;
}

interface PinnedMessage {
  readonly pinned: boolean;
}

interface SourceMessage {
  readonly seq: number;
  readonly source: { readonly title: string; readonly app: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isOpenMessage = (value: unknown): value is OpenMessage =>
  isRecord(value) &&
  typeof value['seq'] === 'number' &&
  typeof value['fresh'] === 'boolean' &&
  (value['pinned'] === undefined || typeof value['pinned'] === 'boolean');

const isPinnedMessage = (value: unknown): value is PinnedMessage =>
  isRecord(value) && typeof value['pinned'] === 'boolean';

const isSourceMessage = (value: unknown): value is SourceMessage => {
  if (!isRecord(value) || typeof value['seq'] !== 'number' || !isRecord(value['source'])) {
    return false;
  }
  const source = value['source'];
  return typeof source['title'] === 'string' && typeof source['app'] === 'string';
};

function listen<T>(
  channel: string,
  valid: (value: unknown) => value is T,
  callback: (value: T) => void,
): () => void {
  const listener = (_event: unknown, value: unknown): void => {
    if (valid(value)) callback(value);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

function invoke(payload: Record<string, unknown>): Promise<InvokeResult> {
  return ipcRenderer.invoke(INVOKE_CHANNEL, payload) as Promise<InvokeResult>;
}

contextBridge.exposeInMainWorld('fengMemo', {
  ready: (): Promise<InvokeResult> => invoke({ action: 'ready' }),
  save: (draft: { text: unknown; keepSource: unknown }): Promise<InvokeResult> =>
    invoke({
      action: 'save',
      text: typeof draft.text === 'string' ? draft.text : '',
      keepSource: draft.keepSource === true,
    }),
  cancel: (): Promise<InvokeResult> => invoke({ action: 'cancel' }),
  pasteImage: (): Promise<InvokeResult> => invoke({ action: 'pasteImage' }),
  setPinned: (on: unknown): Promise<InvokeResult> =>
    invoke({ action: 'setPinned', pinned: on === true }),
  onPinned: (callback: (message: PinnedMessage) => void): (() => void) =>
    listen(PINNED_CHANNEL, isPinnedMessage, callback),
  removeImage: (id: unknown): Promise<InvokeResult> =>
    invoke({ action: 'removeImage', id: typeof id === 'string' ? id : '' }),
  onOpen: (callback: (message: OpenMessage) => void): (() => void) =>
    listen(OPEN_CHANNEL, isOpenMessage, callback),
  onSource: (callback: (message: SourceMessage) => void): (() => void) =>
    listen(SOURCE_CHANNEL, isSourceMessage, callback),
  floatOpen: (): void => {
    ipcRenderer.send(FLOAT_CHANNEL, { action: 'open' });
  },
  floatDragStart: (): void => {
    ipcRenderer.send(FLOAT_CHANNEL, { action: 'dragStart' });
  },
  floatDrag: (dx: unknown, dy: unknown): void => {
    if (typeof dx !== 'number' || typeof dy !== 'number') return;
    ipcRenderer.send(FLOAT_CHANNEL, { action: 'drag', dx, dy });
  },
  floatDragEnd: (): void => {
    ipcRenderer.send(FLOAT_CHANNEL, { action: 'dragEnd' });
  },
});

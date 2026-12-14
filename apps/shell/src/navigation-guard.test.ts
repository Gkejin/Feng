import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (...args: never[]) => void;
const appListeners = new Map<string, Listener>();

vi.mock('electron', () => ({
  app: {
    on: (name: string, listener: Listener) => {
      appListeners.set(name, listener);
    },
  },
  shell: {
    openExternal: () => undefined,
  },
  protocol: {
    handle: () => undefined,
    registerSchemesAsPrivileged: () => undefined,
  },
}));

import { installNavigationGuards } from './navigation';

describe('导航守卫接线', () => {
  beforeEach(() => {
    appListeners.clear();
  });

  it('拦掉外链导航与子帧外链，放行本应用与插件资源，并禁掉新窗口', () => {
    const contentListeners = new Map<string, Listener>();
    const setWindowOpenHandler = vi.fn();
    const contents = {
      on: (name: string, listener: Listener) => {
        contentListeners.set(name, listener);
      },
      setWindowOpenHandler,
    };

    installNavigationGuards();
    const created = appListeners.get('web-contents-created');
    expect(created).toBeTypeOf('function');
    (created as (event: unknown, webContents: unknown) => void)(undefined, contents);

    const prevent = vi.fn();
    const top = contentListeners.get('will-navigate') as (
      event: { preventDefault: () => void },
      url: string,
    ) => void;
    top({ preventDefault: prevent }, 'https://example.com');
    top({ preventDefault: prevent }, 'app://local/');
    expect(prevent).toHaveBeenCalledTimes(1);

    const frame = contentListeners.get('will-frame-navigate') as (details: {
      url: string;
      preventDefault: () => void;
    }) => void;
    frame({ url: 'plugin://sample-panel/client/index.mjs', preventDefault: prevent });
    frame({ url: 'https://example.com', preventDefault: prevent });
    expect(prevent).toHaveBeenCalledTimes(2);
    expect(setWindowOpenHandler).toHaveBeenCalled();
  });
});

it('预览只放当前本机应用的 origin，外网与别的端口仍拦', () => {
  const listeners = new Map<string, Listener>();
  const contents = {
    on: (name: string, listener: Listener) => listeners.set(name, listener),
    setWindowOpenHandler: () => undefined,
  };
  installNavigationGuards({
    isPreviewContents: () => true,
    isAllowedPreviewNavigation: (raw) => new URL(raw).origin === 'http://localhost:3000',
  });
  const created = appListeners.get('web-contents-created');
  (created as (event: unknown, webContents: unknown) => void)(undefined, contents);
  const top = listeners.get('will-navigate') as (
    event: { preventDefault: () => void },
    url: string,
  ) => void;
  const prevent = vi.fn();
  top({ preventDefault: prevent }, 'http://localhost:3000/page');
  top({ preventDefault: prevent }, 'http://localhost:3001/page');
  top({ preventDefault: prevent }, 'https://example.com/');
  expect(prevent).toHaveBeenCalledTimes(2);
});

it('预览子帧按回调放行 PDF 扩展子帧，主帧和别的协议仍拦', () => {
  const listeners = new Map<string, Listener>();
  const contents = {
    on: (name: string, listener: Listener) => listeners.set(name, listener),
    setWindowOpenHandler: () => undefined,
  };
  installNavigationGuards({
    isPreviewContents: () => true,
    isAllowedPreviewFrameNavigation: (raw, isMainFrame) =>
      isMainFrame === false &&
      raw === 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html',
  });
  const created = appListeners.get('web-contents-created');
  (created as (event: unknown, webContents: unknown) => void)(undefined, contents);
  const frame = listeners.get('will-frame-navigate') as (details: {
    url: string;
    isMainFrame?: boolean;
    preventDefault: () => void;
  }) => void;
  const prevent = vi.fn();
  frame({
    url: 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html',
    isMainFrame: false,
    preventDefault: prevent,
  });
  frame({
    url: 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html',
    isMainFrame: true,
    preventDefault: prevent,
  });
  frame({
    url: 'file:///C:/Windows/win.ini',
    isMainFrame: false,
    preventDefault: prevent,
  });
  expect(prevent).toHaveBeenCalledTimes(2);
});

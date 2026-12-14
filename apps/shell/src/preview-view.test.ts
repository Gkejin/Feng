import { tmpdir } from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (...args: never[]) => void;
type RequestListener = (
  details: { resourceType: string; url: string },
  callback: (response: { cancel?: boolean }) => void,
) => void;
const appHandlers = new Map<string, (event: unknown, payload: unknown) => unknown>();
const requestHandlers: RequestListener[] = [];
const externalUrls: string[] = [];

vi.mock('electron', () => ({
  app: { on: () => undefined },
  shell: {
    openExternal: (url: string) => {
      externalUrls.push(url);
    },
  },
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler: () => undefined,
      setPermissionCheckHandler: () => undefined,
      protocol: { handle: () => undefined },
      webRequest: {
        onBeforeRequest: (_filter: unknown, listener: RequestListener) => {
          requestHandlers.push(listener);
        },
      },
    }),
  },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, payload: unknown) => unknown) => {
      appHandlers.set(channel, handler);
    },
    removeHandler: (channel: string) => {
      appHandlers.delete(channel);
    },
  },
  WebContentsView: class {},
}));

import {
  createPreviewController,
  installPreviewIsolation,
  isAllowedPreviewFrameNavigation,
  isPreviewTestMode,
  parseByteRange,
  registerPreviewIpc,
} from './preview-view';
import { CHROMIUM_PDF_VIEWER_EXTENSION_ID } from './preview-scheme';
import type { PreviewStateView } from './preview-state';
import type { PreviewViewLike } from './preview-view';

interface FakeView extends PreviewViewLike {
  readonly urls: string[];
  readonly zoomFactors: number[];
  readonly bounds: { x: number; y: number; width: number; height: number }[];
  readonly visibleHistory: boolean[];
  readonly listeners: Map<string, Listener>;
  emit(event: string, ...args: unknown[]): void;
  openHandler: ((details: { url: string }) => { readonly action: 'deny' }) | null;
  stops: number;
  title: string;
  calls: number;
}

function fakeView(id: number): FakeView {
  const listeners = new Map<string, Listener>();
  const bounds: { x: number; y: number; width: number; height: number }[] = [];
  const visibleHistory: boolean[] = [];
  const zoomFactors: number[] = [];
  const urls: string[] = [];
  let visible = false;
  const view: FakeView = {
    calls: 0,
    stops: 0,
    title: '',
    openHandler: null,
    bounds,
    visibleHistory,
    listeners,
    webContents: {
      id,
      loadURL: (url: string) => {
        urls.push(url);
        return Promise.resolve();
      },
      capturePage: () => Promise.resolve({ toDataURL: () => 'data:image/png;base64,AA' }),
      getTitle: () => view.title,
      setWindowOpenHandler: (handler) => {
        view.openHandler = handler;
      },
      stop: () => {
        view.stops += 1;
      },
      setZoomFactor: (factor: number) => {
        zoomFactors.push(factor);
      },
      on: (event: string, listener: Listener) => {
        listeners.set(event, listener);
      },
    },
    setBounds: (next) => {
      bounds.push(next);
    },
    setVisible: (next) => {
      visible = next;
      visibleHistory.push(next);
    },
    getVisible: () => visible,
    setBackgroundColor: () => undefined,
    zoomFactors,
    urls,
    emit: (event: string, ...args: unknown[]) => {
      const listener = listeners.get(event);
      listener?.(...(args as never[]));
    },
  };
  return view;
}

function setup(exists = true): {
  states: PreviewStateView[];
  views: FakeView[];
  controller: ReturnType<typeof createPreviewController>;
} {
  const states: PreviewStateView[] = [];
  const views: FakeView[] = [];
  const controller = createPreviewController({
    attach: () => undefined,
    focusHost: () => undefined,
    notify: (state) => states.push(state),
    createView: () => {
      const view = fakeView(7);
      views.push(view);
      return view;
    },
    fileExists: () => Promise.resolve(exists),
  });
  return { states, views, controller };
}

describe('预览窗格：一个实例换源', () => {
  it('连开三个源还是同一个视图，换源只改地址', async () => {
    const { views, controller } = setup();
    await controller.openFile('C:\\work\\a.html');
    views[0]?.emit('did-finish-load');
    const firstId = controller.viewId();
    await controller.openFile('C:\\work\\b.png');
    views[0]?.emit('did-finish-load');
    await controller.openFile('C:\\work\\c.htm');
    views[0]?.emit('did-finish-load');
    expect(views).toHaveLength(1);
    expect(controller.viewCount()).toBe(1);
    expect(controller.viewId()).toBe(firstId);
    expect(controller.state().status).toBe('ready');
    expect(controller.state().source?.name).toBe('c.htm');
  });

  it('关掉再开不多建视图，显隐来回切内容还在', async () => {
    const { views, controller } = setup();
    await controller.openFile('C:\\work\\a.html');
    views[0]?.emit('did-finish-load');
    controller.hide();
    expect(controller.state().visible).toBe(false);
    await controller.openFile('C:\\work\\a.html');
    expect(views).toHaveLength(1);
    views[0]?.emit('did-finish-load');
    expect(controller.state().visible).toBe(true);
  });

  it('尺寸按界面报的矩形摆，加载中不显示', async () => {
    const { views, controller } = setup();
    await controller.openFile('C:\\work\\a.html');
    controller.setBounds({ x: 10.4, y: 20.6, width: 400.2, height: 300.9 }, true);
    expect(views[0]?.bounds.at(-1)).toEqual({ x: 10, y: 21, width: 400, height: 301 });
    expect(controller.state().visible).toBe(false);
    views[0]?.emit('did-finish-load');
    controller.setBounds({ x: 0, y: 0, width: 400, height: 300 }, true);
    expect(controller.state().visible).toBe(true);
  });
});

describe('预览窗格：两种打不开', () => {
  it('文件不在了给一句人话，原生视图藏起来', async () => {
    const { views, controller } = setup(false);
    const state = await controller.openFile('C:\\work\\missing.html');
    expect(state.status).toBe('failed');
    expect(state.failure?.title).toBe('打不开这个文件');
    expect(state.failure?.message).toBe('文件不在了：C:\\work\\missing.html');
    expect(state.failure?.filePath).toContain('missing.html');
    expect(state.visible).toBe(false);
    expect(views).toHaveLength(0);
  });

  it('直接送来的不支持类型也不再写旧文案', async () => {
    const { controller } = setup();
    const state = await controller.openFile('C:\\work\\a.txt');
    expect(state.status).toBe('failed');
    expect(state.failure?.title).toBe('打不开这个文件');
    expect(state.failure?.message).toContain('没加载出来：');
  });

  it('读到了但没打开成功，算失败并把视图藏起来', async () => {
    const { views, controller } = setup();
    await controller.openFile('C:\\work\\a.html');
    views[0]?.emit('did-finish-load');
    views[0]?.emit(
      'did-fail-load',
      {},
      -6,
      'ERR_FILE_NOT_FOUND',
      'preview://local/C%3A/a.html',
      true,
    );
    expect(controller.state().status).toBe('failed');
    expect(controller.state().failure?.title).toBe('打不开这个文件');
    expect(controller.state().failure?.message).toBe('没加载出来：C:\\work\\a.html');
    // 被后一次换源打断不算失败。
    await controller.openFile('C:\\work\\b.html');
    views[0]?.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'preview://local/C%3A/b.html', true);
    expect(controller.state().status).toBe('loading');
  });

  it('换源后旧加载的失败不把新文件打成打不开', async () => {
    const { views, controller } = setup();
    await controller.openFile('C:\\work\\old.html');
    const oldUrl = controller.state().url;
    await controller.openFile('C:\\work\\new.html');
    expect(controller.state().status).toBe('loading');
    views[0]?.emit('did-fail-load', {}, -2, 'ERR_FAILED', oldUrl, true);
    expect(controller.state().status).toBe('loading');
    expect(controller.state().source?.path).toBe('C:\\work\\new.html');
  });
});

describe('预览窗格：快照与 IPC', () => {
  beforeEach(() => {
    appHandlers.clear();
  });

  it('快照拿到图，没视图时给空串', async () => {
    const { views, controller } = setup();
    expect(await controller.snapshot()).toBe('');
    await controller.openFile('C:\\work\\a.png');
    views[0]?.emit('did-finish-load');
    expect(await controller.snapshot()).toContain('data:image/png');
  });

  it('IPC 先看来源：来源不对直接拒，对的照常走', async () => {
    const { controller } = setup();
    const openPath = vi.fn(() => Promise.resolve());
    const revealPath = vi.fn();
    const dispose = registerPreviewIpc(controller, {
      isAllowedOrigin: (origin) => origin === 'app://local',
      openPath,
      revealPath,
    });
    const open = appHandlers.get('preview:open');
    await expect(
      open?.({ senderFrame: { origin: 'https://evil.example' } }, { path: 'C:/a.html' }),
    ).rejects.toThrow('页面来源不被允许');
    const state = (await open?.(
      { senderFrame: { origin: 'app://local' } },
      { path: 'C:/a.html' },
    )) as PreviewStateView;
    expect(state.source?.name).toBe('a.html');
    await expect(open?.({ senderFrame: { origin: 'app://local' } }, {})).rejects.toThrow(
      '预览来源不合法',
    );
    const local = { senderFrame: { origin: 'app://local' } };
    const external = appHandlers.get('preview:open-external');
    // 相对路径不知道相对谁，不交给系统
    await expect(external?.(local, { path: 'a.txt' })).rejects.toThrow('预览来源不合法');
    expect(await external?.(local, { path: 'C:/a.png' })).toBe(true);
    expect(openPath).toHaveBeenCalledWith('C:/a.png');
    // 看的类型和文件夹交默认程序；能直接执行的只在文件夹里显示，不替人运行
    expect(await external?.(local, { path: 'C:/a.txt' })).toBe(true);
    expect(openPath).toHaveBeenCalledWith('C:/a.txt');
    expect(await external?.(local, { path: tmpdir() })).toBe(true);
    expect(openPath).toHaveBeenCalledWith(tmpdir());
    expect(await external?.(local, { path: 'C:/装机.exe' })).toBe(false);
    expect(revealPath).toHaveBeenCalledWith('C:/装机.exe');
    expect(openPath).not.toHaveBeenCalledWith('C:/装机.exe');
    const reveal = appHandlers.get('preview:reveal');
    expect(reveal?.(local, { path: 'C:/a.txt' })).toBe(true);
    expect(revealPath).toHaveBeenCalledWith('C:/a.txt');
    expect(() => reveal?.(local, { path: 'a.txt' })).toThrow('路径不完整，没法在文件夹里显示');
    const bounds = appHandlers.get('preview:set-bounds');
    const sized = (await bounds?.(
      { senderFrame: { origin: 'app://local' } },
      { x: '1', y: 2, width: 3, height: 4, visible: false },
    )) as PreviewStateView;
    expect(sized.status).toBe('loading');
    dispose();
    expect(appHandlers.size).toBe(0);
  });
});

describe('PDF 在同一视图里翻页缩放', () => {
  it('PDF 与 HTML 共用视图，翻到第 2 页只换地址', async () => {
    const { views, controller } = setup();
    await controller.openFile('C:\\work\\a.html');
    views[0]?.emit('did-finish-load');
    const id = controller.viewId();
    await controller.openFile('C:\\work\\doc.pdf');
    views[0]?.emit('did-finish-load');
    expect(views).toHaveLength(1);
    expect(controller.viewId()).toBe(id);
    expect(controller.state().source?.kind).toBe('pdf');

    await controller.gotoPdfPage(2);
    expect(controller.viewId()).toBe(id);
    expect(views).toHaveLength(1);
    expect(controller.state().url).toContain('#page=2');
  });

  it('缩放走原生视图的缩放系数，越界收回到合法范围', async () => {
    const { views, controller } = setup();
    await controller.openFile('C:\\work\\doc.pdf');
    views[0]?.emit('did-finish-load');
    controller.setPdfZoom(1.5);
    controller.setPdfZoom(99);
    controller.setPdfZoom(0.01);
    expect(views[0]?.zoomFactors).toEqual([1, 1.5, 5, 0.25]);
  });

  it('换到网页时缩放复位，PDF 的倍数不串过去', async () => {
    const { views, controller } = setup();
    await controller.openFile('C:\\work\\doc.pdf');
    views[0]?.emit('did-finish-load');
    controller.setPdfZoom(3);
    await controller.openFile('C:\\work\\a.html');
    views[0]?.emit('did-finish-load');
    expect(views[0]?.zoomFactors).toEqual([1, 3, 1]);
  });

  it('Range 请求分三段：可满足、忽略、不可满足', () => {
    expect(parseByteRange('bytes=10-19', 100)).toEqual({ kind: 'ok', start: 10, end: 19 });
    expect(parseByteRange('bytes=90-', 100)).toEqual({ kind: 'ok', start: 90, end: 99 });
    expect(parseByteRange('bytes=-10', 100)).toEqual({ kind: 'ok', start: 90, end: 99 });
    expect(parseByteRange('bytes=0-200', 100)).toEqual({ kind: 'ok', start: 0, end: 99 });
    expect(parseByteRange('bytes=abc', 100)).toEqual({ kind: 'ignore' });
    expect(parseByteRange('bytes=5-2', 100)).toEqual({ kind: 'ignore' });
    // 多段明确忽略，不静默取第一段，也不回 multipart。
    expect(parseByteRange('bytes=0-1,5-6', 100)).toEqual({ kind: 'ignore' });
    expect(parseByteRange('bytes=100-', 100)).toEqual({ kind: 'unsatisfiable' });
    expect(parseByteRange('bytes=-99999999999999999999', 100)).toEqual({
      kind: 'unsatisfiable',
    });
    expect(parseByteRange('bytes=0-1', 0)).toEqual({ kind: 'unsatisfiable' });
  });
});

describe('PDF 测试专用 IPC', () => {
  beforeEach(() => {
    appHandlers.clear();
  });

  it('只收真正的数字：页码正整数且有上限，缩放只收正数', async () => {
    const { controller } = setup();
    const dispose = registerPreviewIpc(controller, {
      isAllowedOrigin: (origin) => origin === 'app://local',
      openPath: () => Promise.resolve(),
      testMode: true,
    });
    const page = appHandlers.get('preview:pdf-page');
    const zoom = appHandlers.get('preview:pdf-zoom');
    const event = { senderFrame: { origin: 'app://local' } };
    for (const value of ['2', true, [2], 2.5, 0, -1, 10001, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(page?.(event, { page: value })).rejects.toThrow('页码不合法');
    }
    for (const value of ['1.5', true, [1.5], 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => zoom?.(event, { factor: value })).toThrow('缩放不合法');
    }
    await expect(page?.(event, { page: 2 })).resolves.toBeDefined();
    expect(zoom?.(event, { factor: 1.5 })).toBeDefined();
    dispose();
  });

  it('正式包即使设了 e2e 环境变量也不开测试模式，两个通道挂不出来', () => {
    const env = { FENG_E2E_HIDDEN: '1' } as NodeJS.ProcessEnv;
    const testMode = isPreviewTestMode(env, true);
    expect(testMode).toBe(false);
    const { controller } = setup();
    const dispose = registerPreviewIpc(controller, {
      isAllowedOrigin: (origin) => origin === 'app://local',
      openPath: () => Promise.resolve(),
      testMode,
    });
    expect(appHandlers.has('preview:pdf-page')).toBe(false);
    expect(appHandlers.has('preview:pdf-zoom')).toBe(false);
    dispose();
  });

  it('开发模式才把 PDF 翻页与缩放通道留给 e2e', () => {
    expect(isPreviewTestMode({ FENG_E2E_HIDDEN: '1' }, false)).toBe(true);
    expect(isPreviewTestMode({}, false)).toBe(false);
  });

  it('正式模式不挂 PDF 翻页与缩放通道', () => {
    const { controller } = setup();
    const dispose = registerPreviewIpc(controller, {
      isAllowedOrigin: (origin) => origin === 'app://local',
      openPath: () => Promise.resolve(),
    });
    expect(appHandlers.has('preview:pdf-page')).toBe(false);
    expect(appHandlers.has('preview:pdf-zoom')).toBe(false);
    dispose();
  });
});

describe('本机应用与文件共用一个预览实例', () => {
  beforeEach(() => {
    requestHandlers.splice(0);
    externalUrls.splice(0);
  });
  it('本地文件预览：will-navigate 拦掉非 preview:// 地址', async () => {
    const { views, controller } = setup();
    await controller.openFile('C:\\work\\a.html');
    views[0]?.emit('did-finish-load');
    const allow = vi.fn();
    views[0]?.emit(
      'will-navigate',
      { preventDefault: allow },
      'preview://local/C%3A/work/child.html',
      false,
      true,
    );
    expect(allow).not.toHaveBeenCalled();
    const prevent = vi.fn();
    views[0]?.emit(
      'will-navigate',
      { preventDefault: prevent },
      'file:///C:/Windows/win.ini',
      false,
      true,
    );
    expect(prevent).toHaveBeenCalled();
    expect(controller.state().failure?.reason).toBe('external-address');
  });

  it('本地文件预览：will-frame-navigate 拦掉非 preview:// 子帧', async () => {
    const { views, controller } = setup();
    await controller.openFile('C:\\work\\a.html');
    views[0]?.emit('did-finish-load');
    const allow = vi.fn();
    views[0]?.emit('will-frame-navigate', {
      url: 'preview://local/C%3A/work/child.html',
      preventDefault: allow,
    });
    expect(allow).not.toHaveBeenCalled();
    const prevent = vi.fn();
    views[0]?.emit('will-frame-navigate', {
      url: 'file:///C:/Windows/win.ini',
      preventDefault: prevent,
    });
    expect(prevent).toHaveBeenCalled();
    expect(controller.state().failure?.reason).toBe('external-address');
  });

  it('PDF 预览：放行 Chromium PDF 查看器扩展子帧，藏起再放回后仍不断授权；其他扩展与 HTML 子帧仍拦', async () => {
    const pdfViewerFrameUrl = `chrome-extension://${CHROMIUM_PDF_VIEWER_EXTENSION_ID}/index.html`;
    const otherExtensionFrameUrl = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/index.html';
    const { views, controller } = setup();
    await controller.openFile('C:\\work\\doc.pdf');
    views[0]?.emit('did-finish-load');

    // 先藏起来再放回：主帧加载完成约百毫秒后 PDF 查看器导航内部扩展子帧，必须放行不失败。
    controller.hide();
    await controller.openFile('C:\\work\\doc.pdf');
    views[0]?.emit('did-finish-load');

    const allowPdfSubframe = vi.fn();
    views[0]?.emit('will-frame-navigate', {
      url: pdfViewerFrameUrl,
      isMainFrame: false,
      preventDefault: allowPdfSubframe,
    });
    expect(allowPdfSubframe).not.toHaveBeenCalled();
    expect(controller.state().status).toBe('ready');
    expect(isAllowedPreviewFrameNavigation(pdfViewerFrameUrl, false)).toBe(true);
    expect(isAllowedPreviewFrameNavigation(pdfViewerFrameUrl, true)).toBe(false);
    expect(isAllowedPreviewFrameNavigation(otherExtensionFrameUrl, false)).toBe(false);

    // 顶层切过去或别的扩展子帧仍然拦。
    const preventTop = vi.fn();
    views[0]?.emit('will-navigate', { preventDefault: preventTop }, pdfViewerFrameUrl);
    expect(preventTop).toHaveBeenCalled();
    expect(controller.state().status).toBe('failed');
    expect(controller.state().failure?.reason).toBe('external-address');

    // 换回 PDF 后，别的扩展仍拦。
    await controller.openFile('C:\\work\\doc.pdf');
    views[0]?.emit('did-finish-load');
    const preventOther = vi.fn();
    views[0]?.emit('will-frame-navigate', {
      url: otherExtensionFrameUrl,
      isMainFrame: false,
      preventDefault: preventOther,
    });
    expect(preventOther).toHaveBeenCalled();
    expect(controller.state().failure?.reason).toBe('external-address');

    // 非 PDF（HTML 预览）即使地址是 PDF 查看器扩展子帧也照样拦。
    await controller.openFile('C:\\work\\a.html');
    views[0]?.emit('did-finish-load');
    expect(isAllowedPreviewFrameNavigation(pdfViewerFrameUrl, false)).toBe(false);
    const preventInHtml = vi.fn();
    views[0]?.emit('will-frame-navigate', {
      url: pdfViewerFrameUrl,
      isMainFrame: false,
      preventDefault: preventInHtml,
    });
    expect(preventInHtml).toHaveBeenCalled();
    expect(controller.state().failure?.reason).toBe('external-address');
  });

  it('本地文件预览时外网脚本图片一律拦下，本机应用预览照旧', async () => {
    const { views, controller } = setup();
    await controller.openFile('C:\\work\\a.html');
    views[0]?.emit('did-finish-load');
    installPreviewIsolation();
    const listener = requestHandlers.at(-1);
    expect(listener).toBeTypeOf('function');
    const script = vi.fn();
    listener?.({ resourceType: 'script', url: 'https://cdn.example.com/app.js' }, script);
    expect(script).toHaveBeenCalledWith({ cancel: true });
    const image = vi.fn();
    listener?.({ resourceType: 'image', url: 'https://cdn.example.com/pixel.png' }, image);
    expect(image).toHaveBeenCalledWith({ cancel: true });
    // 换到本机应用后，同一条监听器对外网脚本照旧放行。
    await controller.openUrl('http://localhost:3000/');
    views[0]?.emit('did-finish-load');
    const appScript = vi.fn();
    listener?.({ resourceType: 'script', url: 'https://cdn.example.com/app.js' }, appScript);
    expect(appScript).toHaveBeenCalledWith({});
  });
  it('网址先按主机带端口取名，加载完改用页面标题', async () => {
    const { views, controller } = setup();
    await controller.openUrl('http://localhost:3000/');
    expect(controller.state().source?.name).toBe('localhost:3000');
    if (views[0] !== undefined) {
      views[0].title = '本机应用首页';
    }
    views[0]?.emit('did-finish-load');
    expect(controller.state().source?.name).toBe('本机应用首页');
  });

  it('本机地址换源打开，外网地址只回中文说明、不 loadURL', async () => {
    const { views, controller } = setup();
    await controller.openUrl('http://localhost:3000/app');
    views[0]?.emit('did-finish-load');
    expect(controller.state().source?.kind).toBe('app');
    expect(controller.state().status).toBe('ready');
    expect(views[0]?.urls).toEqual(['http://localhost:3000/app']);

    const blocked = await controller.openUrl('https://example.com/');
    expect(blocked.status).toBe('failed');
    expect(blocked.failure?.reason).toBe('external-address');
    expect(blocked.failure?.title).toBe('只能预览本机地址（localhost、127.0.0.1）');
    expect(blocked.failure?.message).toBe('');
    expect(views[0]?.urls).toHaveLength(1);
  });

  it('坏地址不打开，带凭据本机地址照常打开', async () => {
    const { views, controller } = setup();
    const bad = await controller.openUrl('不是地址');
    expect(bad.failure?.reason).toBe('invalid-address');
    await controller.openUrl('http://user:pass@localhost:3000');
    views[0]?.emit('did-finish-load');
    expect(controller.state().status).toBe('ready');
    expect(views[0]?.urls).toEqual(['http://user:pass@localhost:3000/']);
  });

  it('同源换页后头部来源与刷新地址跟着当前页走', async () => {
    const { views, controller } = setup();
    await controller.openUrl('http://localhost:3000/');
    views[0]?.emit('did-finish-load');
    views[0]?.emit('did-navigate', {}, 'http://localhost:3000/page2', true);
    expect(controller.state().source?.path).toBe('http://localhost:3000/page2');
    expect(controller.state().url).toBe('http://localhost:3000/page2');
    await controller.refresh();
    expect(views[0]?.urls.at(-1)).toBe('http://localhost:3000/page2');
  });

  it('换源加载中到达的旧 in-page 事件不抢先发 ready', async () => {
    const { states, views, controller } = setup();
    await controller.openUrl('http://localhost:3000/old');
    views[0]?.emit('did-finish-load');
    await controller.openUrl('http://localhost:3000/new');
    states.splice(0);
    views[0]?.emit('did-navigate-in-page', {}, 'http://localhost:3000/old#stale', true);
    expect(controller.state().status).toBe('loading');
    expect(controller.state().url).toBe('http://localhost:3000/new');
    expect(states.map((state) => state.status)).toEqual([]);
  });

  it('Electron 45 的真实 will-redirect 签名：同源 302 放行', async () => {
    const { views, controller } = setup();
    await controller.openUrl('http://localhost:3000/');
    views[0]?.emit('did-finish-load');
    views[0]?.emit('will-redirect', {}, 'http://localhost:3000/page2', false, true);
    views[0]?.emit('did-navigate', {}, 'http://localhost:3000/page2', true);
    expect(controller.state().status).toBe('ready');
    expect(controller.state().url).toBe('http://localhost:3000/page2');
    expect(views[0]?.stops).toBe(0);
  });

  it('真实 will-redirect 签名：外站 302 挡住并出本机地址说明', async () => {
    const { views, controller } = setup();
    await controller.openUrl('http://localhost:3000/');
    views[0]?.emit('did-finish-load');
    views[0]?.emit('will-redirect', {}, 'https://example.com/', false, true);
    expect(controller.state().status).toBe('failed');
    expect(controller.state().failure?.reason).toBe('external-address');
    expect(controller.state().failure?.title).toBe('只能预览本机地址（localhost、127.0.0.1）');
    expect(controller.state().failure?.message).toBe('');
    expect(views[0]?.stops).toBe(1);
  });

  it('真实 will-redirect 签名：外站子帧重定向不打断主文档', async () => {
    const { views, controller } = setup();
    await controller.openUrl('http://localhost:3000/');
    views[0]?.emit('did-finish-load');
    views[0]?.emit('will-redirect', {}, 'https://example.com/frame', false, false);
    expect(controller.state().status).toBe('ready');
    expect(views[0]?.stops).toBe(0);
  });

  it('一次外站 302 只推一次失败，后续失败与完成事件不闪 ready', async () => {
    const { states, views, controller } = setup();
    await controller.openUrl('http://localhost:3000/');
    views[0]?.emit('did-finish-load');
    installPreviewIsolation();
    const listener = requestHandlers.at(-1);
    states.splice(0);
    views[0]?.emit('will-redirect', {}, 'https://example.com/', false, true);
    views[0]?.emit('did-start-navigation', {}, 'https://example.com/', false, true);
    views[0]?.emit('did-fail-load', {}, -20, 'ERR_BLOCKED_BY_CLIENT', 'https://example.com/', true);
    views[0]?.emit('did-finish-load');
    expect(states.map((state) => state.status)).toEqual(['failed']);
    expect(views[0]?.stops).toBe(1);
    // 拦外站不清当前应用 origin：同源子资源仍按本机应用预览放行。
    const script = vi.fn();
    listener?.({ resourceType: 'script', url: 'http://localhost:3000/app.js' }, script);
    expect(script).toHaveBeenCalledWith({});
  });

  it('新窗只转交 http/https，preview:// 与 file:// 拒绝且不转交', async () => {
    const { views, controller } = setup();
    await controller.openUrl('http://localhost:3000/');
    expect(views[0]?.openHandler?.({ url: 'https://example.com/' })).toEqual({ action: 'deny' });
    expect(views[0]?.openHandler?.({ url: 'preview://local/C%3A/Windows/win.ini' })).toEqual({
      action: 'deny',
    });
    expect(views[0]?.openHandler?.({ url: 'file:///C:/Windows/win.ini' })).toEqual({
      action: 'deny',
    });
    expect(externalUrls).toEqual(['https://example.com/']);
  });

  it('webRequest 只拦主框架和子框架，外网脚本图片放行', async () => {
    const { views, controller } = setup();
    await controller.openUrl('http://localhost:3000/');
    views[0]?.emit('did-finish-load');
    installPreviewIsolation();
    const listener = requestHandlers.at(-1);
    expect(listener).toBeTypeOf('function');

    const script = vi.fn();
    listener?.({ resourceType: 'script', url: 'https://example.com/app.js' }, script);
    expect(script).toHaveBeenCalledWith({});

    const frame = vi.fn();
    listener?.({ resourceType: 'subFrame', url: 'https://example.com/frame' }, frame);
    expect(frame).toHaveBeenCalledWith({ cancel: true });
    expect(controller.state().status).toBe('ready');

    const main = vi.fn();
    listener?.({ resourceType: 'mainFrame', url: 'https://example.com/' }, main);
    expect(main).toHaveBeenCalledWith({ cancel: true });
    // 普通外链请求只取消并交系统浏览器，不把本机预览打成失败页；302 的失败页由 will-redirect 覆盖。
    expect(controller.state().status).toBe('ready');
  });

  it('HTML、图片、PDF、本机应用轮着开仍只有一个视图', async () => {
    const { views, controller } = setup();
    await controller.openFile('C:\\work\\a.html');
    views[0]?.emit('did-finish-load');
    await controller.openFile('C:\\work\\a.png');
    views[0]?.emit('did-finish-load');
    await controller.openFile('C:\\work\\a.pdf');
    views[0]?.emit('did-finish-load');
    await controller.openUrl('http://127.0.0.1:3000/');
    views[0]?.emit('did-finish-load');
    expect(views).toHaveLength(1);
    expect(controller.viewCount()).toBe(1);
  });
});

describe('翻页被打断', () => {
  it('ERR_ABORTED 不算打不开，预览保持 ready', async () => {
    const listeners = new Map<string, Listener>();
    const loadURL = vi.fn((url: string) => {
      if (url.includes('#page=2')) {
        const error = new Error('ERR_ABORTED') as Error & { code?: string };
        error.code = 'ERR_ABORTED';
        return Promise.reject(error);
      }
      return Promise.resolve();
    });
    const view: PreviewViewLike = {
      webContents: {
        id: 9,
        loadURL,
        capturePage: () => Promise.resolve({ toDataURL: () => '' }),
        setWindowOpenHandler: () => undefined,
        stop: () => undefined,
        setZoomFactor: () => undefined,
        on: (event: string, listener: Listener) => listeners.set(event, listener),
      },
      setBounds: () => undefined,
      setVisible: () => undefined,
      getVisible: () => false,
      setBackgroundColor: () => undefined,
    };
    const controller = createPreviewController({
      attach: () => undefined,
      focusHost: () => undefined,
      notify: () => undefined,
      createView: () => view,
      fileExists: () => Promise.resolve(true),
    });
    await controller.openFile('C:\\work\\doc.pdf');
    listeners.get('did-finish-load')?.();
    const state = await controller.gotoPdfPage(2);
    expect(state.status).toBe('ready');
    expect(state.failure).toBeNull();
    expect(state.url).toContain('#page=2');
    expect(state.visible).toBe(true);
  });

  function controlledController(loadURL: (url: string) => Promise<void>): {
    controller: ReturnType<typeof createPreviewController>;
    listeners: Map<string, Listener>;
  } {
    const listeners = new Map<string, Listener>();
    const view: PreviewViewLike = {
      webContents: {
        id: 42,
        loadURL,
        capturePage: () => Promise.resolve({ toDataURL: () => '' }),
        setWindowOpenHandler: () => undefined,
        stop: () => undefined,
        setZoomFactor: () => undefined,
        on: (event: string, listener: Listener) => listeners.set(event, listener),
      },
      setBounds: () => undefined,
      setVisible: () => undefined,
      getVisible: () => false,
      setBackgroundColor: () => undefined,
    };
    const controller = createPreviewController({
      attach: () => undefined,
      focusHost: () => undefined,
      notify: () => undefined,
      createView: () => view,
      fileExists: () => Promise.resolve(true),
    });
    return { controller, listeners };
  }

  it('ERR_FAILED 是打不开，不算翻页被打断', async () => {
    const { controller, listeners } = controlledController((url) => {
      if (url.includes('#page=2')) {
        const error = new Error('ERR_FAILED') as Error & { code?: string };
        error.code = 'ERR_FAILED';
        return Promise.reject(error);
      }
      return Promise.resolve();
    });
    await controller.openFile('C:\\work\\doc.pdf');
    listeners.get('did-finish-load')?.();
    const state = await controller.gotoPdfPage(2);
    expect(state.status).toBe('failed');
    expect(state.failure?.reason).toBe('load-failed');
  });

  it('换源与翻页撞车时序号旧的翻页结果丢掉，不回退到旧文件', async () => {
    const pageResolve: { current: (() => void) | null } = { current: null };
    const pendingPage = new Promise<void>((resolve) => {
      pageResolve.current = resolve;
    });
    const { controller, listeners } = controlledController((url) => {
      if (url.includes('#page=2')) {
        return pendingPage;
      }
      return Promise.resolve();
    });
    await controller.openFile('C:\\work\\doc.pdf');
    listeners.get('did-finish-load')?.();
    const pageTurn = controller.gotoPdfPage(2);
    // 换源发生在这次翻页加载还没回来之前。
    await controller.openFile('C:\\work\\new.pdf');
    listeners.get('did-finish-load')?.();
    pageResolve.current?.();
    const state = await pageTurn;
    expect(state.source?.path).toBe('C:\\work\\new.pdf');
    expect(state.url).not.toContain('#page=2');
  });
});

import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (request: { url: string; headers: Headers }) => Promise<Response>;

const mocks = vi.hoisted(() => ({
  handler: null as Handler | null,
  stat: vi.fn(),
  realpath: vi.fn(),
  createReadStream: vi.fn(),
}));

vi.mock('node:fs', () => ({ createReadStream: mocks.createReadStream }));
vi.mock('node:fs/promises', () => ({ stat: mocks.stat, realpath: mocks.realpath }));
vi.mock('electron', () => ({
  session: {
    fromPartition: () => ({
      protocol: {
        handle: (_scheme: string, handler: Handler) => {
          mocks.handler = handler;
        },
      },
    }),
  },
  ipcMain: { handle: () => undefined, removeHandler: () => undefined },
  WebContentsView: class {},
}));

import {
  attachPreviewProtocol,
  createPreviewController,
  type PreviewViewLike,
} from './preview-view';
import { previewUrlForFile } from './preview-scheme';

function fakeView(): PreviewViewLike & {
  emit(event: string, ...args: unknown[]): void;
} {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  return {
    webContents: {
      id: 1,
      loadURL: () => Promise.resolve(),
      capturePage: () => Promise.resolve({ toDataURL: () => '' }),
      setWindowOpenHandler: () => undefined,
      stop: () => undefined,
      setZoomFactor: () => undefined,
      on: (event: string, listener: (...args: unknown[]) => void) => {
        listeners.set(event, listener);
      },
    },
    setBounds: () => undefined,
    setVisible: () => undefined,
    getVisible: () => false,
    setBackgroundColor: () => undefined,
    emit: (event: string, ...args: unknown[]) => {
      listeners.get(event)?.(...args);
    },
  };
}

function request(path: string, range?: string): { url: string; headers: Headers } {
  const headers = new Headers();
  if (range !== undefined) {
    headers.set('range', range);
  }
  return { url: previewUrlForFile(path), headers };
}

describe('preview:// 协议：目录白名单与流式 Range', () => {
  let controller: ReturnType<typeof createPreviewController>;
  let view: ReturnType<typeof fakeView>;

  beforeEach(async () => {
    mocks.handler = null;
    mocks.stat.mockReset();
    mocks.realpath.mockReset();
    mocks.createReadStream.mockReset();
    mocks.stat.mockResolvedValue({ size: 100, isFile: () => true });
    mocks.realpath.mockImplementation((value: string) => Promise.resolve(value));
    mocks.createReadStream.mockImplementation(
      (_path: string, options?: { start: number; end: number }) =>
        Readable.from([Buffer.from(options === undefined ? 'whole' : '0123456789')]),
    );
    attachPreviewProtocol();
    view = fakeView();
    controller = createPreviewController({
      attach: () => undefined,
      focusHost: () => undefined,
      notify: () => undefined,
      createView: () => view,
      fileExists: () => Promise.resolve(true),
    });
    await controller.openFile('C:\\work\\doc.pdf');
  });

  it('当前文件夹外的绝对路径 403，连 stat 都不做', async () => {
    const response = await mocks.handler?.(request('C:\\Windows\\win.ini'));
    expect(response?.status).toBe(403);
    expect(mocks.stat).not.toHaveBeenCalled();
  });

  it('子目录里的 css、图片与 iframe 子页放行', async () => {
    for (const file of [
      'C:\\work\\assets\\app.css',
      'C:\\work\\img\\pic.png',
      'C:\\work\\child.html',
    ]) {
      const response = await mocks.handler?.(request(file));
      expect(response?.status).toBe(200);
    }
  });

  it('符号链接指向文件夹外，realpath 之后 403', async () => {
    mocks.realpath.mockImplementation((value: string) =>
      Promise.resolve(value.includes('link.png') ? 'C:\\secret\\real.png' : value),
    );
    const response = await mocks.handler?.(request('C:\\work\\link.png'));
    expect(response?.status).toBe(403);
    expect(mocks.stat).not.toHaveBeenCalled();
  });

  // 读当前文件本身用的是换源时 realpath 核好、记进许可的那条路径（假 realpath 原样返回 C:\\work\\doc.pdf）。
  it('可满足 Range 回 206，并让 createReadStream 只读那一段', async () => {
    const response = await mocks.handler?.(request('C:\\work\\doc.pdf', 'bytes=10-19'));
    expect(response?.status).toBe(206);
    expect(response?.headers.get('content-range')).toBe('bytes 10-19/100');
    expect(response?.headers.get('content-length')).toBe('10');
    expect(mocks.createReadStream).toHaveBeenCalledWith('C:\\work\\doc.pdf', {
      start: 10,
      end: 19,
    });
    expect(await response?.text()).toBe('0123456789');
  });

  it('起点越界回 416，后缀超大数也回 416', async () => {
    const start = await mocks.handler?.(request('C:\\work\\doc.pdf', 'bytes=100-'));
    expect(start?.status).toBe(416);
    expect(start?.headers.get('content-range')).toBe('bytes */100');
    expect(start?.headers.get('accept-ranges')).toBe('bytes');
    expect(start?.headers.get('content-type')).toContain('pdf');
    const suffix = await mocks.handler?.(
      request('C:\\work\\doc.pdf', 'bytes=-99999999999999999999'),
    );
    expect(suffix?.status).toBe(416);
    expect(mocks.createReadStream).not.toHaveBeenCalled();
  });

  it('多段 Range 明确忽略：回整份 200，不取第一段', async () => {
    const response = await mocks.handler?.(request('C:\\work\\doc.pdf', 'bytes=0-1,5-6'));
    expect(response?.status).toBe(200);
    expect(response?.headers.get('content-range')).toBeNull();
    expect(mocks.createReadStream).toHaveBeenCalledWith('C:\\work\\doc.pdf');
    expect(await response?.text()).toBe('whole');
  });

  it('预览被藏起来再放回来，PDF 仍按段读，读盘许可不清', async () => {
    controller.setBounds({ x: 0, y: 0, width: 400, height: 300 }, true);
    controller.setBounds({ x: 0, y: 0, width: 0, height: 0 }, false);
    controller.setBounds({ x: 0, y: 0, width: 400, height: 300 }, true);
    const response = await mocks.handler?.(request('C:\\work\\doc.pdf', 'bytes=0-9'));
    expect(response?.status).toBe(206);
    expect(mocks.createReadStream).toHaveBeenCalledWith('C:\\work\\doc.pdf', { start: 0, end: 9 });
  });

  it('真调 hide() 再 show() 后仍按段读，隐藏不清读盘许可', async () => {
    controller.hide();
    controller.show();
    const response = await mocks.handler?.(request('C:\\work\\doc.pdf', 'bytes=0-9'));
    expect(response?.status).toBe(206);
    expect(mocks.createReadStream).toHaveBeenCalledWith('C:\\work\\doc.pdf', { start: 0, end: 9 });
  });

  it('判定与读盘都用 realpath 之后的同一条路径', async () => {
    mocks.realpath.mockImplementation((value: string) =>
      Promise.resolve(value.includes('doc.pdf') ? 'C:\\work\\real.pdf' : value),
    );
    // 真实路径换源时核好记进许可：重开一次，许可里就是 realpath 之后那条。
    await controller.openFile('C:\\work\\doc.pdf');
    const response = await mocks.handler?.(request('C:\\work\\doc.pdf', 'bytes=0-9'));
    expect(response?.status).toBe(206);
    expect(mocks.stat).toHaveBeenCalledWith('C:\\work\\real.pdf');
    expect(mocks.createReadStream).toHaveBeenCalledWith('C:\\work\\real.pdf', {
      start: 0,
      end: 9,
    });
  });

  it('加载失败后走 failWith，当前文件读盘许可立刻失效', async () => {
    view.emit(
      'did-fail-load',
      {},
      -6,
      'ERR_FILE_NOT_FOUND',
      'preview://local/C%3A/work/doc.pdf',
      true,
    );
    expect(controller.state().status).toBe('failed');
    const response = await mocks.handler?.(request('C:\\work\\doc.pdf', 'bytes=0-9'));
    expect(response?.status).toBe(403);
  });

  it('藏起再放回后一串并发按段读：当前文件不再逐个 realpath，忙时偶发没核到也不回 403', async () => {
    controller.setBounds({ x: 0, y: 0, width: 400, height: 300 }, true);
    controller.setBounds({ x: 0, y: 0, width: 0, height: 0 }, false);
    controller.setBounds({ x: 0, y: 0, width: 400, height: 300 }, true);
    mocks.realpath.mockClear();
    // 机器一忙，放回之后再核当前文件的真实路径就会失败：许可里换源时已经核好，不该受影响。
    mocks.realpath.mockImplementation(() => Promise.reject(new Error('EBUSY')));
    const handler = mocks.handler;
    if (handler === null) throw new Error('协议没挂上');
    const responses = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        handler(request('C:\\work\\doc.pdf', `bytes=${index * 10}-${index * 10 + 9}`)),
      ),
    );
    expect(responses.map((item) => item.status)).toEqual(Array.from({ length: 8 }, () => 206));
    expect(mocks.realpath).not.toHaveBeenCalled();
  });

  it('同目录资源只再核目标一条，当前文件用许可里核好的真实路径', async () => {
    mocks.realpath.mockClear();
    const response = await mocks.handler?.(request('C:\\work\\assets\\app.css'));
    expect(response?.status).toBe(200);
    expect(mocks.realpath.mock.calls.map((call: unknown[]) => String(call[0]))).toEqual([
      'C:/work/assets/app.css',
    ]);
  });

  it('换源后旧文件的许可连同核好的真实路径一起收回', async () => {
    await controller.openFile('C:\\other\\next.pdf');
    const old = await mocks.handler?.(request('C:\\work\\doc.pdf', 'bytes=0-9'));
    expect(old?.status).toBe(403);
    const current = await mocks.handler?.(request('C:\\other\\next.pdf', 'bytes=0-9'));
    expect(current?.status).toBe(206);
  });

  it('subst 映射盘根下的同目录文件仍只放当前这一个', async () => {
    mocks.realpath.mockImplementation((value: string) => {
      const key = value.toLowerCase().replace(/\\/g, '/');
      if (key === 'q:/index.html') {
        return Promise.resolve('D:\\mapped\\index.html');
      }
      if (key === 'q:/other.txt') {
        return Promise.resolve('D:\\mapped\\other.txt');
      }
      return Promise.resolve(value);
    });
    await controller.openFile('Q:\\index.html');
    const current = await mocks.handler?.(request('Q:\\index.html', 'bytes=0-9'));
    expect(current?.status).toBe(206);
    const other = await mocks.handler?.(request('Q:\\other.txt', 'bytes=0-9'));
    expect(other?.status).toBe(403);
  });

  it('没有 Range 时也是流式整份，不先 readFile 进内存', async () => {
    const response = await mocks.handler?.(request('C:\\work\\doc.pdf'));
    expect(response?.status).toBe(200);
    expect(response?.headers.get('content-length')).toBe('100');
    expect(mocks.createReadStream).toHaveBeenCalledWith('C:\\work\\doc.pdf');
  });
});

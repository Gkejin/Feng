import { describe, expect, it, vi } from 'vitest';

type Listener = (...args: never[]) => void;

const fake = vi.hoisted(() => {
  const windows: FakeWindow[] = [];
  class FakeContents {
    url = '';
    listeners = new Map<string, Listener>();
    openHandler: ((details: { url: string }) => { action: string }) | null = null;
    inputs: unknown[] = [];
    getURL() {
      return this.url;
    }
    on(name: string, listener: Listener) {
      this.listeners.set(name, listener);
    }
    setWindowOpenHandler(handler: (details: { url: string }) => { action: string }) {
      this.openHandler = handler;
    }
    executeJavaScript(script: string) {
      return Promise.resolve(`跑了：${script}`);
    }
    insertText(text: string) {
      this.inputs.push(text);
      return Promise.resolve();
    }
    sendInputEvent(event: unknown) {
      this.inputs.push(event);
    }
  }
  class FakeWindow {
    webContents = new FakeContents();
    destroyed = false;
    shown = false;
    closedListener: (() => void) | null = null;
    loaded: string[] = [];
    constructor(public options: Record<string, unknown>) {
      windows.push(this);
    }
    isDestroyed() {
      return this.destroyed;
    }
    loadURL(url: string) {
      this.loaded.push(url);
      this.webContents.url = url;
      return url.includes('fail') ? Promise.reject(new Error('中止')) : Promise.resolve();
    }
    on(name: string, listener: () => void) {
      if (name === 'closed') this.closedListener = listener;
    }
    show() {
      this.shown = true;
    }
    focus() {
      this.shown = true;
    }
    close() {
      this.destroyed = true;
      this.closedListener?.();
    }
  }
  const ses = {
    userAgent: '',
    setUserAgent(value: string) {
      this.userAgent = value;
    },
    permission: null as null | ((a: unknown, b: unknown, cb: (ok: boolean) => void) => void),
    setPermissionRequestHandler(
      handler: (a: unknown, b: unknown, cb: (ok: boolean) => void) => void,
    ) {
      this.permission = handler;
    },
    checked: 0,
    setPermissionCheckHandler() {
      this.checked += 1;
    },
  };
  return { windows, FakeWindow, ses };
});

vi.mock('electron', () => ({
  BrowserWindow: fake.FakeWindow,
  session: { fromPartition: () => fake.ses },
}));

import {
  createGeminiWindowPage,
  GEMINI_URL,
  isAllowedGeminiUrl,
  isGeminiSession,
  plainChromeUserAgent,
} from './gemini-window';

describe('Gemini 窗口', () => {
  it('只放行谷歌那几个域名的 https 地址', () => {
    expect(isAllowedGeminiUrl('https://gemini.google.com/app')).toBe(true);
    expect(isAllowedGeminiUrl('https://accounts.google.com/x')).toBe(true);
    expect(isAllowedGeminiUrl('http://gemini.google.com/app')).toBe(false);
    expect(isAllowedGeminiUrl('https://evil-google.com/')).toBe(false);
    expect(isAllowedGeminiUrl('不是地址')).toBe(false);
    expect(plainChromeUserAgent('150.0')).toContain('Chrome/150.0');
    expect(plainChromeUserAgent('150.0')).not.toContain('Electron');
  });

  it('窗口藏着开、去别处的导航和新窗口都拦下、权限一律不给，关掉后再用会重开', async () => {
    const page = createGeminiWindowPage({ icon: 'icon.png' });
    await expect(page.run('1')).rejects.toThrow('关掉');
    await expect(page.insertText('字')).rejects.toThrow('关掉');
    await expect(page.pressEnter()).rejects.toThrow('关掉');

    await page.open(false);
    const win = fake.windows.at(-1)!;
    expect(win.options['show']).toBe(false);
    expect(win.loaded).toEqual([GEMINI_URL]);
    expect(isGeminiSession(fake.ses as never)).toBe(true);
    expect(fake.ses.userAgent).not.toContain('Electron');
    let granted = true;
    fake.ses.permission?.(null, 'media', (ok) => {
      granted = ok;
    });
    expect(granted).toBe(false);

    const contents = win.webContents;
    expect(contents.openHandler?.({ url: 'https://example.com' })).toEqual({ action: 'deny' });
    contents.openHandler?.({ url: 'https://accounts.google.com/login' });
    expect(win.loaded.at(-1)).toBe('https://accounts.google.com/login');
    const prevented = vi.fn();
    (contents.listeners.get('will-navigate') as (e: unknown, url: string) => void)(
      { preventDefault: prevented },
      'https://example.com',
    );
    (contents.listeners.get('will-redirect') as (e: unknown, url: string) => void)(
      { preventDefault: prevented },
      'https://gemini.google.com/app',
    );
    expect(prevented).toHaveBeenCalledTimes(1);

    await page.open(false);
    expect(fake.windows.at(-1)).toBe(win);
    await page.open(true);
    expect(win.loaded.filter((url) => url === GEMINI_URL)).toHaveLength(2);

    await expect(page.run('1+1')).resolves.toBe('跑了：1+1');
    await page.insertText('你好');
    await page.pressEnter();
    expect(contents.inputs[0]).toBe('你好');
    expect(contents.inputs).toHaveLength(4);
    page.show();
    expect(win.shown).toBe(true);

    win.close();
    page.show();
    const reopened = fake.windows.at(-1)!;
    expect(reopened).not.toBe(win);
    expect(reopened.loaded).toEqual([GEMINI_URL]);
  });

  it('跳登录页时打开报中止也不出错', async () => {
    const page = createGeminiWindowPage();
    const spy = vi.spyOn(fake.FakeWindow.prototype, 'loadURL').mockRejectedValue(new Error('中止'));
    await expect(page.open(true)).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

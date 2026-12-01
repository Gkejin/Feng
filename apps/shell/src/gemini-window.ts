import { BrowserWindow, session, type Session } from 'electron';
import type { GeminiPage } from './gemini-web';

/**
 * 风自己的 Gemini 窗口：单独一份登录分区（persist:gemini），只装谷歌的页面；
 * 用户在里面自己登录谷歌账号，风不读、不存、不转发 cookie 和令牌。
 * 窗口平时藏着干活，要登录、出错时才摆到用户面前；用户关掉了下次用到再开。
 */

export const GEMINI_URL = 'https://gemini.google.com/app';
const PARTITION = 'persist:gemini';

/** 只让窗口去这些谷歌域名：登录会跳 accounts.google.com，个别账号还会经过 youtube 的登录页。 */
const ALLOWED_HOSTS = ['google.com', 'gstatic.com', 'googleusercontent.com', 'youtube.com'];

export function isAllowedGeminiUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    return ALLOWED_HOSTS.some(
      (host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`),
    );
  } catch {
    return false;
  }
}

/**
 * 去掉 Electron 和本应用的标记，只留和 Chrome 一样的那串：谷歌登录页见到 Electron 会给空白页或拒登
 * （ChatALL 踩过，源码 src/bots/google/BardBot.js 有同样处理，2026-12-01 查）。
 */
export function plainChromeUserAgent(chromeVersion: string): string {
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
}

let configured: Session | null = null;

function geminiSession(): Session {
  if (configured !== null) return configured;
  const ses = session.fromPartition(PARTITION);
  ses.setUserAgent(plainChromeUserAgent(process.versions.chrome));
  // 摄像头、麦克风、通知、定位一律不给：只是填字、取字。
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  configured = ses;
  return ses;
}

/** 这个会话是不是 Gemini 窗口那份（导航守卫按它放行谷歌域名）。 */
export function isGeminiSession(target: Session): boolean {
  return configured !== null && target === configured;
}

export function createGeminiWindowPage(options: { readonly icon?: string } = {}): GeminiPage {
  let win: BrowserWindow | null = null;

  function ensureWindow(): BrowserWindow {
    if (win !== null && !win.isDestroyed()) return win;
    const created = new BrowserWindow({
      width: 1100,
      height: 820,
      show: false,
      title: 'Gemini',
      autoHideMenuBar: true,
      ...(options.icon === undefined ? {} : { icon: options.icon }),
      webPreferences: {
        session: geminiSession(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // 藏着干活时也照常跑定时器，不然等回答会被浏览器放慢。
        backgroundThrottling: false,
      },
    });
    const contents = created.webContents;
    // 新窗口一律不开；谷歌之外的地址一律不去（外链不替用户打开浏览器）。
    contents.setWindowOpenHandler(({ url }) => {
      if (isAllowedGeminiUrl(url)) void created.loadURL(url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (!isAllowedGeminiUrl(url)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!isAllowedGeminiUrl(url)) event.preventDefault();
    });
    created.on('closed', () => {
      win = null;
    });
    win = created;
    return created;
  }

  async function load(target: BrowserWindow): Promise<void> {
    try {
      await target.loadURL(GEMINI_URL);
    } catch {
      // 跳去登录页时 loadURL 会报中止；页面照样在，后面看页面现状判断。
    }
  }

  return {
    async open(fresh) {
      const existed = win !== null && !win.isDestroyed();
      const target = ensureWindow();
      if (fresh || !existed) await load(target);
    },
    show() {
      const target = ensureWindow();
      if (target.webContents.getURL() === '') void load(target);
      target.show();
      target.focus();
    },
    run<T>(script: string): Promise<T> {
      const target = win;
      if (target === null || target.isDestroyed()) {
        return Promise.reject(new Error('Gemini 窗口被关掉了'));
      }
      return target.webContents.executeJavaScript(script, true) as Promise<T>;
    },
    insertText(text) {
      const target = win;
      if (target === null || target.isDestroyed()) {
        return Promise.reject(new Error('Gemini 窗口被关掉了'));
      }
      return target.webContents.insertText(text);
    },
    pressEnter() {
      const target = win;
      if (target === null || target.isDestroyed()) {
        return Promise.reject(new Error('Gemini 窗口被关掉了'));
      }
      target.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      target.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
      target.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
      return Promise.resolve();
    },
  };
}

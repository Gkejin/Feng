import { app, shell, type WebContents } from 'electron';
import { parsePluginResourcePath } from './plugin-scheme';
import { isAllowedPreviewUrl } from './preview-scheme';
import { APP_ORIGIN } from './ui-protocol';

/** 外链白名单默认空；确需打开外部页面时在这里显式加 host，不用 webview、不传 actions。 */
const EXTERNAL_HOST_ALLOWLIST = new Set<string>();

export function isAllowedAppUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}` === APP_ORIGIN;
  } catch {
    return false;
  }
}

export function isAllowedFrameUrl(raw: string): boolean {
  // file:// 子帧显式拒绝，不能只靠 Chromium 默认拦截；本地文件读盘只走 preview://。
  if (/^file:/i.test(raw)) {
    return false;
  }
  if (isAllowedAppUrl(raw)) {
    return true;
  }
  try {
    const url = new URL(raw);
    return url.protocol === 'plugin:' && parsePluginResourcePath(raw) !== null;
  } catch {
    return false;
  }
}

export function openExternalIfAllowed(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !EXTERNAL_HOST_ALLOWLIST.has(url.host)) {
      return false;
    }
    void shell.openExternal(url.href);
    return true;
  } catch {
    return false;
  }
}

export interface NavigationGuardOptions {
  /** 这个 WebContents 是不是预览窗格的原生视图：它多一条 preview:// 的放行规则。 */
  readonly isPreviewContents?: (contents: WebContents) => boolean;
  /** 预览里的本次来源还允许哪些导航：本机应用只放当前 origin，文件预览不放别的地址。 */
  readonly isAllowedPreviewNavigation?: (raw: string) => boolean;
  /**
   * 这个 WebContents 是不是风自己的 Gemini 窗口；是的话它要去的地址（含子帧）交 isAllowedOwnUrl 判，
   * 那个窗口自己只放谷歌的几个域名，新窗口照样一律不开。
   */
  readonly isOwnSiteContents?: (contents: WebContents) => boolean;
  readonly isAllowedOwnUrl?: (raw: string) => boolean;
}

/** 预览里点到别的网站不在窗格里跳，http/https 交系统浏览器，别的协议只拦。 */
export function handOffToSystemBrowser(raw: string): void {
  try {
    const url = new URL(raw);
    // 这里放宽到 http，依据规格 03-群聊和会话.md「拦下的事」一行：
    // 本机应用预览的外链 http/https 都交系统浏览器；dev-manual E-07 的 https 限制不适用于此例外。
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      void shell.openExternal(url.href);
    }
  } catch {
    // 解析不出来就当普通外链处理：只拦不转交。
  }
}

export function installNavigationGuards(options: NavigationGuardOptions = {}): void {
  app.on('web-contents-created', (_event, contents: WebContents) => {
    const isPreview = options.isPreviewContents?.(contents) ?? false;
    const isOwnSite = options.isOwnSiteContents?.(contents) ?? false;
    const ownAllowed = (url: string): boolean =>
      isOwnSite && (options.isAllowedOwnUrl?.(url) ?? false);
    contents.on('will-navigate', (event, url) => {
      if (isAllowedAppUrl(url) || ownAllowed(url)) {
        return;
      }
      // 预览视图读的是本机文件：preview:// 按解析出来的绝对路径放行，别的地址一律拦。
      if (
        isPreview &&
        (isAllowedPreviewUrl(url) || (options.isAllowedPreviewNavigation?.(url) ?? false))
      ) {
        return;
      }
      if (isPreview) {
        handOffToSystemBrowser(url);
      }
      event.preventDefault();
    });
    contents.on('will-frame-navigate', (details) => {
      if (
        isAllowedFrameUrl(details.url) ||
        ownAllowed(details.url) ||
        (isOwnSite && details.url.startsWith('about:')) ||
        (isPreview &&
          (isAllowedPreviewUrl(details.url) ||
            (options.isAllowedPreviewNavigation?.(details.url) ?? false)))
      ) {
        return;
      }
      details.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (isPreview) {
        handOffToSystemBrowser(url);
      }
      return { action: 'deny' };
    });
  });
}

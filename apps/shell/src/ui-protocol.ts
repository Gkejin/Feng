import * as electron from 'electron';
import { PLUGIN_IFRAME_CSP, TOKEN_HEADER } from '@feng/contracts';
import { DATA_BLOCKER_PAGE_CSP, dataBlockerPageHtml, type DataBlock } from './data-blocker-page';
import { parsePluginResourcePath, PLUGIN_SCHEME, pluginSchemePrivileges } from './plugin-scheme';
import { previewSchemePrivileges } from './preview-scheme';

export const APP_SCHEME = 'app';
export const APP_HOST = 'local';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

const PLUGIN_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/** 界面当前还从这几个只读端点取插件声明、已装清单和插件目录；只在壳侧窄转发，不进通用白名单。 */
const LOCAL_READONLY_PATHS = ['/slots', '/plugins', '/plugin-catalog', '/settings/declarations'];

export function toLocalReadonlyRequestUrl(requestUrl: string, port: number): string | null {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (
    url.protocol !== `${APP_SCHEME}:` ||
    url.host !== APP_HOST ||
    url.search !== '' ||
    url.hash !== '' ||
    !LOCAL_READONLY_PATHS.includes(url.pathname)
  ) {
    return null;
  }
  return `http://127.0.0.1:${port}${url.pathname}`;
}

/** app:// 只能带口令转发这三类路径；其余同源路径一律不给打基座。 */
function isAllowedAppPath(pathname: string): boolean {
  if (
    pathname.includes('..') ||
    pathname.includes('\\') ||
    pathname.includes('\0') ||
    /%2e|%5c|%00|%2f/i.test(pathname)
  ) {
    return false;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  // 二次编码解出来仍带 %，直接挡掉，不给编码穿越留第二层。
  if (
    decoded.includes('%') ||
    decoded.includes('\\') ||
    decoded.includes('\0') ||
    decoded.includes('..') ||
    decoded.includes(':')
  ) {
    return false;
  }
  const segments = decoded.split('/').slice(1);
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return false;
  }
  if (decoded === '/index.html') {
    return true;
  }
  if (segments[0] === 'assets' && segments.length >= 2) {
    return true;
  }
  return (
    segments[0] === 'plugins' &&
    segments.length >= 4 &&
    PLUGIN_ID_PATTERN.test(segments[1] ?? '') &&
    segments[2] === 'client'
  );
}

export function isAllowedOrigin(origin: string | null): boolean {
  return origin === APP_ORIGIN;
}

export function toBaseRequestUrl(requestUrl: string, port: number): string | null {
  // URL 构造器会把 /assets/../index.html 归一化成 /index.html，先按原串挡掉穿越。
  const rawPath = requestUrl.split(/[?#]/, 1)[0] ?? '';
  if (
    rawPath.includes('..') ||
    rawPath.includes('\\') ||
    rawPath.includes('\0') ||
    /%2e|%5c|%00|%2f/i.test(rawPath)
  ) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (url.protocol !== `${APP_SCHEME}:` || url.host !== APP_HOST) {
    return null;
  }

  const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
  if (!isAllowedAppPath(pathname)) {
    return null;
  }
  return `http://127.0.0.1:${port}${pathname}${url.search}`;
}

/** 界面自身也从基座取，基座没握手时窗口没东西可加载；这时由壳给一张启动页兜底。 */
const STARTUP_PAGE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

function isUiDocumentRequest(requestUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return false;
  }
  if (url.protocol !== `${APP_SCHEME}:` || url.host !== APP_HOST) {
    return false;
  }
  return url.pathname === '/' || url.pathname === '/index.html';
}

/**
 * 启动页只做两件事：把基座现状说清楚，连上后自己刷回真界面。
 * 用内联脚本是因为这张页没有任何静态资源可取，风格与状态栏保持一致（深色底、单行状态）。
 */
function startupPageHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>风</title>
    <style>
      html,
      body {
        margin: 0;
        height: 100%;
        background: #14161a;
        color: #e8eaed;
        font-family: 'Microsoft YaHei', system-ui, sans-serif;
      }
      main {
        height: 100%;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 12px;
      }
      h1 {
        margin: 0;
        font-size: 20px;
        font-weight: 600;
      }
      p {
        margin: 0;
        font-size: 14px;
        color: #9aa0a6;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>风</h1>
      <p id="host-state">基座还在启动，稍等一下……</p>
    </main>
    <script>
      (() => {
        const stateText = { running: '正在运行', restarting: '正在重启', stopped: '已停止' };
        const line = document.getElementById('host-state');
        // 只管把现状显示出来；换回真界面由主进程在握手到达时做，免得两边各刷一次。
        const tick = async () => {
          try {
            const status = await window.fengApp.getHostStatus();
            line.textContent =
              '基座没连上（' +
              (stateText[status.status] || '状态未知') +
              '），正在重试，连上后会自动进入界面……';
          } catch (error) {
            line.textContent = '基座没连上，正在重试，连上后会自动进入界面……';
          }
          window.setTimeout(tick, 1000);
        };
        tick();
      })();
    </script>
  </body>
</html>
`;
}

export function registerAppScheme(): void {
  electron.protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
    ...pluginSchemePrivileges(),
    // S26 预览窗格读本机文件用 preview://，不开 file://（E-08）。
    ...previewSchemePrivileges(),
  ]);
}

export function attachUiProtocol(
  getPort: () => number,
  getToken: () => string,
  getDataBlock: () => DataBlock | null = () => null,
  onStartupPage: () => void = () => undefined,
): void {
  electron.protocol.handle(APP_SCHEME, async (request) => {
    // 数据目录写不进去时基座没起，窗口只给挡板。
    const block = getDataBlock();
    if (block !== null && isUiDocumentRequest(request.url)) {
      return new Response(dataBlockerPageHtml(block), {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': DATA_BLOCKER_PAGE_CSP,
        },
      });
    }
    // 兼容界面现有的两个只读 fetch：主进程带口令取，但这两个路径不进通用转发白名单。
    const local = toLocalReadonlyRequestUrl(request.url, getPort());
    if (local !== null) {
      return fetch(local, { headers: { [TOKEN_HEADER]: getToken() } });
    }
    // 窗口不再等握手才建，握手没到就没人伺服界面，这时先给启动页。
    if (getPort() === 0 && isUiDocumentRequest(request.url)) {
      // 告诉主进程窗口现在停在启动页：基座重启期间点「重新加载」也会走到这里，
      // 不记下这一笔，新握手到了不会换回真界面，窗口一直停在启动页（复审 R12）。
      onStartupPage();
      return new Response(startupPageHtml(), {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': STARTUP_PAGE_CSP,
        },
      });
    }
    const target = toBaseRequestUrl(request.url, getPort());
    if (target === null) {
      return new Response('禁止的地址', { status: 403 });
    }
    return fetch(target, { headers: { [TOKEN_HEADER]: getToken() } });
  });
}

/** 插件 iframe 只能取自己插件目录下的资源；口令仍由主进程补上，iframe 里拿不到。 */
export function attachPluginProtocol(getPort: () => number, getToken: () => string): void {
  electron.protocol.handle(PLUGIN_SCHEME, async (request) => {
    const target = parsePluginResourcePath(request.url);
    if (target === null) {
      return new Response('禁止的地址', { status: 403 });
    }
    const response = await fetch(`http://127.0.0.1:${getPort()}${target}`, {
      headers: { [TOKEN_HEADER]: getToken() },
    });
    const headers = new Headers(response.headers);
    headers.set('content-security-policy', PLUGIN_IFRAME_CSP);
    // sandbox 帧是 opaque origin，模块脚本跨源加载需要显式 CORS 放行（无凭据）。
    headers.set('access-control-allow-origin', '*');
    return new Response(response.body, { status: response.status, headers });
  });
}

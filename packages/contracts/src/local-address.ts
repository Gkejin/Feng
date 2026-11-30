/**
 * S26 预览能开的本机地址：主进程守门、界面入口（命令面板填地址、成员回复里的链接）用同一个判断，
 * 挡下时说的两句也只写在这里（规格 03「能预览什么」和「文字」预览那行）。
 * 只用 URL 运算，不引 node 模块：界面也要能用。
 */

export const PREVIEW_ADDRESS_INVALID = '这个地址格式不对';
export const PREVIEW_ADDRESS_EXTERNAL = '只能预览本机地址（localhost、127.0.0.1）';

/** 127/8 与 IPv4 映射 IPv6 都按回环算；localhost 末尾根点等价。 */
function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, '');
  if (host === 'localhost' || host === '[::1]') {
    return true;
  }
  if (/^127(?:\.\d{1,3}){3}$/.test(host)) {
    return true;
  }
  const mapped = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/.exec(host);
  if (mapped === null) {
    return false;
  }
  const high = Number.parseInt(mapped[1] ?? '', 16);
  return high >>> 8 === 127;
}

/** 只认 http 的本机回环地址；凭据保留给应用登录用，局域网 IP、0.0.0.0 与外网不算。 */
export function parseLocalAppUrl(raw: string): string | null {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return null;
  }
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'http:' || !isLoopbackHostname(url.hostname)) {
      return null;
    }
    // localhost. 与 localhost 等价；规范化后再交给 loadURL，导航白名单也按同一地址比。
    if (url.hostname.toLowerCase() === 'localhost.') {
      url.hostname = 'localhost';
    }
    return url.href;
  } catch {
    return null;
  }
}

/** 判断是不是一个完整 http/https 地址，用来区分「格式不对」与「外网地址」。 */
export function parseWebUrl(raw: string): URL | null {
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/**
 * 人手填的地址：没写协议的（localhost:3000、127.0.0.1:8080/app）按 http 补上，跟浏览器地址栏一样；
 * 写了协议的、不像地址的原样交回，由 previewAddressProblem 说哪里不对。
 */
export function typedPreviewAddress(raw: string): string {
  const value = raw.trim();
  return /^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d+)?(?:[/?#].*)?$/i.test(value)
    ? `http://${value}`
    : value;
}

/** 能开回 ''；不能开回挡下的那一句，填地址的地方原样显示。 */
export function previewAddressProblem(address: string): string {
  if (parseLocalAppUrl(address) !== null) {
    return '';
  }
  return parseWebUrl(address) === null ? PREVIEW_ADDRESS_INVALID : PREVIEW_ADDRESS_EXTERNAL;
}

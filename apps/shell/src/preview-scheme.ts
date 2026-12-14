/**
 * S26 预览窗格的本地文件协议：本地页面走 preview:// 自定义协议，不开 file://（E-08）。
 * 这里只管「路径 ↔ 地址」和类型判定；真读文件在 preview-view.ts 里按预览会话收口。
 */
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';

export const PREVIEW_SCHEME = 'preview';
export const PREVIEW_HOST = 'local';
export const PREVIEW_ORIGIN = `${PREVIEW_SCHEME}://${PREVIEW_HOST}`;
/** 预览视图用自己的会话：不与主界面共享 cookie 与缓存，也不与外部网页共享。 */
export const PREVIEW_PARTITION = 'persist:preview';

export type PreviewKind = 'html' | 'image' | 'pdf' | 'app';

/** PDF 走 Chromium 内置查看器，与网页、图片共用同一个预览视图。 */
const PREVIEW_KINDS: Readonly<Record<string, PreviewKind>> = {
  '.html': 'html',
  '.htm': 'html',
  '.pdf': 'pdf',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.svg': 'image',
};

function comparablePath(value: string): string {
  const absolute = resolve(value);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

/**
 * 前两个参数应当是 realpath 之后的真实路径；第三个是输入路径是否落在盘根，
 * 用来钉住 subst 映射盘：realpath 会把它还原成普通目录，但语义上仍是盘根，只放当前文件。
 * 当前文件本身与所在文件夹（含子文件夹）里的资源都放行；符号链接 realpath 指到外面就进不来。
 */
export function isPreviewResourcePath(
  realSourcePath: string,
  realRequestedPath: string,
  sourceAtRoot = false,
): boolean {
  if (realSourcePath === '' || realRequestedPath === '') {
    return false;
  }
  const source = comparablePath(realSourcePath);
  const target = comparablePath(realRequestedPath);
  if (source === target) {
    return true;
  }
  const root = dirname(source);
  // 盘根（C:\）、共享根（\\server\share）与 subst 映射盘根下的整棵子树就是整盘/整共享：
  // 当前文件落在根上时只放它一个（上面相等那一句已放行），其余一律不读。
  if (sourceAtRoot || dirname(root) === root) {
    return false;
  }
  const rest = relative(root, target);
  if (rest === '' || isAbsolute(rest)) {
    return false;
  }
  const parts = rest.split(sep);
  return !parts.includes('..');
}

/** 网页会去取同一目录下的样式、脚本和字体，这些也照扩展名给类型，其余一律当二进制流。 */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.pdf': 'application/pdf',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

export function previewKindOf(filePath: string): PreviewKind | null {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    return null;
  }
  return PREVIEW_KINDS[extname(filePath.trim()).toLowerCase()] ?? null;
}

/**
 * 交系统默认程序打开的类型：看的文档、数据、图片、音视频、压缩包。能直接执行的（exe、bat、cmd、ps1、
 * js、vbs、py、lnk、msi 这类）和代码文件不在里面，它们的默认程序可能就是去运行；这类路径只在文件夹里显示。
 */
const DEFAULT_APP_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.log',
  '.csv',
  '.tsv',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.pdf',
  '.html',
  '.htm',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.bmp',
  '.ico',
  '.mp3',
  '.wav',
  '.m4a',
  '.flac',
  '.mp4',
  '.mov',
  '.mkv',
  '.webm',
  '.docx',
  '.xlsx',
  '.pptx',
  '.odt',
  '.ods',
  '.odp',
  '.rtf',
  '.zip',
  '.7z',
]);

export function openableWithDefaultApp(filePath: string): boolean {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    return false;
  }
  return DEFAULT_APP_EXTENSIONS.has(extname(filePath.trim()).toLowerCase());
}

/** 只认完整路径（盘符开头或网络共享）：成员给的相对路径不知道相对谁，不拿去开。 */
export function isAbsoluteLocalPath(filePath: string): boolean {
  return (
    typeof filePath === 'string' && /^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\|\/)/u.test(filePath.trim())
  );
}

export function contentTypeOf(filePath: string): string {
  return CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

export function previewSchemePrivileges(): {
  scheme: string;
  privileges: { standard: boolean; secure: boolean; supportFetchAPI: boolean };
}[] {
  return [
    {
      scheme: PREVIEW_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
  ];
}

/**
 * 绝对路径 → preview://local/…：每段单独编码，冒号、空格和中文都不会打坏地址。
 * Windows 路径 C:/a/b.html 编成 /C%3A/a/b.html；POSIX 绝对路径多留一个前导斜杠写回原位。
 */
export function previewUrlForFile(filePath: string): string {
  const normalized = filePath.trim().replace(/\\/g, '/');
  const segments = normalized.replace(/^\/+/, '').split('/');
  const posix = normalized.startsWith('/') ? '/' : '';
  return `${PREVIEW_ORIGIN}/${posix}${segments.map((segment) => encodeURIComponent(segment)).join('/')}`;
}

/** 地址 → 绝对路径：只认绝对路径，带 . / .. 段、二次编码、反斜杠的一律不认。 */
export function parsePreviewFilePath(raw: string): string | null {
  if (typeof raw !== 'string' || raw === '' || raw.includes('\\') || raw.includes('\0')) {
    return null;
  }
  if (/%2e|%5c|%00/i.test(raw)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${PREVIEW_SCHEME}:` || parsed.host !== PREVIEW_HOST) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (decoded.includes('%') || decoded.includes('\0') || decoded.includes('\\')) {
    return null;
  }
  const isDotSegment = (segment: string): boolean =>
    segment === '' || segment === '.' || segment === '..';
  if (decoded.startsWith('//')) {
    // POSIX 绝对路径：多出来的那个前导斜杠是区分用的，还原时去掉一个。
    const absolute = decoded.slice(1);
    const parts = absolute.split('/').slice(1);
    if (
      parts.length === 0 ||
      parts.some(isDotSegment) ||
      parts.some((part) => part.includes(':'))
    ) {
      return null;
    }
    return absolute;
  }
  const usable = decoded
    .slice(1)
    .split('/')
    .filter((segment) => segment !== '');
  if (
    usable.length === 0 ||
    usable.some(isDotSegment) ||
    usable.slice(1).some((segment) => segment.includes(':'))
  ) {
    return null;
  }
  const joined = usable.join('/');
  return /^[A-Za-z]:\//.test(joined) ? joined : null;
}

/** 导航守卫用：预览自己的协议里、解析得出本地绝对路径的地址才放行。 */
export function isAllowedPreviewUrl(raw: string): boolean {
  return parsePreviewFilePath(raw) !== null;
}

/** webRequest 只拦外网地址：preview:// 是自己的读盘协议，不算外网。 */
export function isPreviewSchemeUrl(raw: string): boolean {
  try {
    return new URL(raw).protocol === `${PREVIEW_SCHEME}:`;
  } catch {
    return false;
  }
}

/** Chromium 内置 PDF 查看器扩展：PDF 预览加载后会在扩展子帧里渲染工具栏和按段读取。 */
export const CHROMIUM_PDF_VIEWER_EXTENSION_ID = 'mhjfbmdgcfjbbpaeojofohoefgiehjai';

/** 只认 Chromium 内置 PDF 查看器自己的扩展地址，别的扩展和协议一律不认。 */
export function isPdfViewerExtensionUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === 'chrome-extension:' && parsed.host === CHROMIUM_PDF_VIEWER_EXTENSION_ID
    );
  } catch {
    return false;
  }
}

// 本机地址判断和界面共用一份（contracts/local-address）：界面入口先挡，主进程这里再守一道。
export { parseLocalAppUrl, parseWebUrl } from '@feng/contracts';

import { Buffer } from 'node:buffer';
import { HOST_REPLY_EVENT, type HostAskRequest } from '@feng/contracts';
import * as electron from 'electron';
import { analyzeImage as analyzeImageWithNative, type ImageAnalysis } from './knowledge-search';

/**
 * 本体替插件代办的那一头：基座已经按清单核过能力，这里只管办和回话。
 * 弹窗、写文件、在资源管理器里选中都由外壳注入，单测用假的。
 */

export interface HostBridgeDeps {
  saveDialog(options: {
    title: string;
    defaultName: string;
    extensions: readonly string[];
  }): Promise<string | null>;
  pickFolder(title: string): Promise<string | null>;
  writeText(path: string, text: string): Promise<void>;
  reveal(path: string): void;
  reply(pluginId: string, payload: Record<string, unknown>): Promise<unknown>;
  /**
   * 分析图片；外壳默认用 nativeImage 实现，单测注入假的。
   * 设成可选，兼容还没接上这一项的旧本体接线。
   */
  analyzeImage?: (buffer: Uint8Array) => ImageAnalysis | Promise<ImageAnalysis>;
}

/** 图片代办的入参上限和超时：别让一张大图或坏图把外壳拖死。 */
const MAX_ANALYZE_BYTES = 10 * 1024 * 1024;
const ANALYZE_TIMEOUT_MS = 10 * 1000;

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback;
}

/** 收 base64（可带 data URL 前缀）或 0~255 的字节数组，超上限、格式坏、没给都报错。 */
function decodeImage(args: Readonly<Record<string, unknown>>): Uint8Array {
  const raw = args['base64'];
  if (typeof raw === 'string') {
    const base64 = raw.replace(/^data:[^,]*,/u, '').replace(/\s/gu, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(base64) || base64.length % 4 !== 0) {
      throw new Error('图片 base64 格式不对');
    }
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length > MAX_ANALYZE_BYTES) throw new Error('图片太大');
    return buffer;
  }
  const bytes = args['bytes'];
  if (Array.isArray(bytes)) {
    if (bytes.length > MAX_ANALYZE_BYTES) throw new Error('图片太大');
    if (!bytes.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
      throw new Error('图片字节数组格式不对');
    }
    return Uint8Array.from(bytes);
  }
  throw new Error('没给图片数据');
}

/** 分析超时就放弃，插件那边不会一直等；定时器不拦进程退出。 */
function withTimeout<T>(work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('图片分析超时')), ANALYZE_TIMEOUT_MS);
    (timer as { unref?: () => void }).unref?.();
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** 文件名里 Windows 不认的字符换成空格，太长截短；什么都不剩就用备用名。 */
export function safeFileName(name: string, fallback: string, maxChars = 60): string {
  const cleaned = name
    // eslint-disable-next-line no-control-regex -- 控制字符同样不能进文件名
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/gu, '')
    .slice(0, maxChars)
    .trim();
  return cleaned === '' ? fallback : cleaned;
}

async function run(request: HostAskRequest, deps: HostBridgeDeps): Promise<unknown> {
  const { args } = request;
  if (request.op === 'saveTextFile') {
    const extension = text(args['extension'], 'md').replace(/^\./u, '');
    const name = `${safeFileName(text(args['name']), text(args['fallbackName'], '导出'))}.${extension}`;
    const path = await deps.saveDialog({
      title: text(args['title'], '存到哪里'),
      defaultName: name,
      extensions: [extension],
    });
    if (path === null) return { canceled: true };
    await deps.writeText(path, typeof args['text'] === 'string' ? args['text'] : '');
    deps.reveal(path);
    return { path };
  }
  if (request.op === 'pickFolder') {
    const path = await deps.pickFolder(text(args['title'], '选一个文件夹'));
    return path === null ? { canceled: true } : { path };
  }
  if (request.op === 'analyzeImage') {
    const buffer = decodeImage(args);
    const analyze =
      deps.analyzeImage ??
      ((data: Uint8Array) =>
        analyzeImageWithNative(
          data,
          electron.nativeImage as unknown as Parameters<typeof analyzeImageWithNative>[1],
        ));
    const analysis = await withTimeout(Promise.resolve().then(() => analyze(buffer)));
    return {
      width: analysis.width,
      height: analysis.height,
      color: analysis.color,
      style: analysis.style,
      thumbnail: analysis.thumbnail,
    };
  }
  const path = text(args['path']);
  if (path === '') throw new Error('没给要打开的位置');
  deps.reveal(path);
  return { path };
}

/** 办一件代办并把结果回给发请求的插件；办不成也回，插件那边不会一直等。 */
export async function handleHostRequest(
  request: HostAskRequest,
  deps: HostBridgeDeps,
): Promise<void> {
  let payload: Record<string, unknown>;
  try {
    payload = { requestId: request.requestId, ok: true, result: await run(request, deps) };
  } catch (error: unknown) {
    payload = {
      requestId: request.requestId,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  await deps.reply(request.pluginId, payload);
}

export { HOST_REPLY_EVENT };

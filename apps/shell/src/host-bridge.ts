import { HOST_REPLY_EVENT, type HostAskRequest } from '@feng/contracts';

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
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback;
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

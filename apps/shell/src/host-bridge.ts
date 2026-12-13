import { Buffer } from 'node:buffer';
import {
  HOST_REPLY_EVENT,
  MODEL_SERVICES_CALL_PATHS,
  normalizeBaseUrl,
  type ButlerSecretClearResult,
  type CanvasImportArgs,
  type CanvasImportCanceled,
  type CanvasImportResult,
  type CanvasExportArgs,
  type CanvasExportCanceled,
  type CanvasExportResult,
  type ButlerSecretRefRequest,
  type ButlerSecretRevealResult,
  type ButlerSecretStatus,
  type HostAskRequest,
  type ModelService,
  type ModelServicesCallResult,
} from '@feng/contracts';
import * as electron from 'electron';
import { analyzeImage as analyzeImageWithNative, type ImageAnalysis } from './image-analyze';
import { testModelService } from './model-secret';
import {
  createTaskHandoffHost,
  type TaskHandoffDialog,
  type TaskHandoffFs,
  type TaskHandoffHost,
} from './task-handoff-host';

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
  /**
   * 画布导入：外壳按数据文件夹、主窗口和 electron 现搭的实现，单测注入假的。
   * 只收画布名；素材路径、符号链接、大小、张数上限都在实现里校验。
   */
  canvasImport?: (args: CanvasImportArgs) => Promise<CanvasImportResult | CanvasImportCanceled>;
  /**
   * 画布导出：外壳按主窗口和 electron 现搭的实现，单测注入假的。
   * 只收文件名和 base64；选文件夹、路径穿越、非法文件名、张数大小上限都在实现里校验。
   */
  canvasExport?: (args: CanvasExportArgs) => Promise<CanvasExportResult | CanvasExportCanceled>;
  /**
   * 按服务编号读设置里「模型服务」那一条；查不到回 null。
   * 地址、类型、密钥编号都由外壳照这一条取，插件传的地址和密钥编号一概不认。单测注入假的。
   */
  modelService(serviceId: string): Promise<ModelService | null>;
  /** 模型服务密钥：只由外壳主进程经手，明文不回插件。单测注入假的。 */
  secretStatus(request: ButlerSecretRefRequest): Promise<ButlerSecretStatus>;
  secretClear(request: ButlerSecretRefRequest): Promise<ButlerSecretClearResult>;
  secretReveal(request: ButlerSecretRefRequest): Promise<ButlerSecretRevealResult>;
  /** 任务资料包：选目录的对话框、文件操作、问 render-run、剪贴板、打开路径都由外壳注入。 */
  dialog?: TaskHandoffDialog;
  fs?: Partial<TaskHandoffFs>;
  taskSnapshot?: (taskId: string) => Promise<Record<string, unknown> | null>;
  renderRunState?: (sessionId: string) => Promise<unknown>;
  clipboard?: { writeText(text: string): void | Promise<void> };
  openPath?: (path: string) => void | Promise<unknown>;
  showItemInFolder?: (path: string) => void;
  /** 外壳自己校验过的任务交付文件标识 -> 真实绝对路径。 */
  taskDeliveryValidator?: (id: string) => Promise<string>;
  fetch: typeof fetch;
}

/** 图片代办的入参上限和超时：别让一张大图或坏图把外壳拖死。 */
const MAX_ANALYZE_BYTES = 10 * 1024 * 1024;
const ANALYZE_TIMEOUT_MS = 10 * 1000;
/** 代发模型请求的等待上限：一次问答、一批向量都不该让插件干等。 */
const MODEL_SERVICES_CALL_TIMEOUT_MS = 30 * 1000;

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** token 仓跟着注入的这一组依赖走：单测各用各的，不会串到别家的资料包。 */
const handoffHosts = new WeakMap<HostBridgeDeps, TaskHandoffHost>();
function taskHandoffHostOf(deps: HostBridgeDeps): TaskHandoffHost {
  let host = handoffHosts.get(deps);
  if (host === undefined) {
    host = createTaskHandoffHost({
      dialog: deps.dialog,
      fs: deps.fs,
      taskSnapshot: deps.taskSnapshot,
      renderRunState: deps.renderRunState,
      validator: deps.taskDeliveryValidator,
      clipboard: deps.clipboard,
      openPath: deps.openPath,
      showItemInFolder: deps.showItemInFolder,
    });
    handoffHosts.set(deps, host);
  }
  return host;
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
        reject(error instanceof Error ? error : new Error(String(error)));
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

/**
 * 按插件给的编号从设置里查出那一项服务：地址、类型、密钥编号都只认设置里的。
 * 插件夹带 baseUrl、secretRef、type 时一律忽略，不让它把密钥发到自己的地址。
 */
async function modelServiceOf(
  args: Readonly<Record<string, unknown>>,
  deps: HostBridgeDeps,
): Promise<ModelService> {
  const raw = args['serviceId'];
  const serviceId = typeof raw === 'string' ? raw.trim() : '';
  const service = serviceId === '' ? null : await deps.modelService(serviceId);
  if (service === null) throw new Error('没有这项模型服务');
  return service;
}

/**
 * 模型服务密钥代办：三个 op 都只收设置里那项服务的编号，地址、类型、密钥编号由外壳自己查。
 * status/clear 只回状态掩码，test 在本体内存里取明文发一次请求，只把 { ok, models, reason }
 * 回给插件；插件多给的 model 名只当请求参数（回空列表时照它回一个）。
 * 密钥编号为 0 的免密服务（本机或局域网）密钥库里没有这一项，三个 op 都不去取、不去清：
 * status 回未配置，clear 直接算清好了，test 不带鉴权头直接取模型列表。
 * 明文绝不放进回包、也不进日志。
 */
async function runModelServicesSecret(
  args: Readonly<Record<string, unknown>>,
  deps: HostBridgeDeps,
): Promise<unknown> {
  const op = args['op'];
  if (op !== 'status' && op !== 'clear' && op !== 'test') {
    throw new Error('模型服务代办不认识这个操作');
  }
  const service = await modelServiceOf(args, deps);
  const secretRef = service.secretRef;
  // 0 是免密服务：不占密钥编号，密钥库里根本没有这一项，取不到会误报「还没存密钥」。
  const noKey = secretRef === 0;
  if (op === 'status') {
    if (noKey) return { state: 'unconfigured', maskedTail: null };
    const status = await deps.secretStatus({ secretRef });
    return { state: status.state, maskedTail: status.maskedTail };
  }
  if (op === 'clear') {
    if (!noKey) await deps.secretClear({ secretRef });
    return { cleared: true };
  }
  if (op === 'test') {
    // 插件给的模型名只当请求参数用：不拿它改地址，也不拿它当密钥编号。
    const rawModel = args['model'];
    const model = typeof rawModel === 'string' ? rawModel.trim() : '';
    // 免密服务没有密钥可取：空密钥，请求里也就不带鉴权头。
    let apiKey = '';
    if (!noKey) {
      const revealed = await deps.secretReveal({ secretRef });
      if (!revealed.ok) {
        return {
          ok: false,
          reason:
            revealed.state === 'unconfigured'
              ? '还没存这个服务的密钥，先存好密钥再测'
              : '密钥解不开：可能换过系统或口令，重新存一次密钥再测',
        };
      }
      apiKey = revealed.plaintext;
    }
    // 明文只在这一行传给复用做测服务的纯函数，只发一次模型列表请求，不回插件。
    const result = await testModelService(
      { type: service.type, baseUrl: service.baseUrl, apiKey },
      deps.fetch,
    );
    if (result.ok && result.models.length === 0 && model !== '') {
      return { ok: true, models: [model] };
    }
    return result;
  }
  throw new Error('模型服务代办不认识这个操作');
}

/**
 * 服务地址只许干净的 http/https：带查询串或锚点的地址可能把请求带去别处，
 * 停用的服务也不代发。回 null 表示这项服务现在不能代发。
 */
function checkedBaseUrl(service: ModelService): string | null {
  const baseUrl = normalizeBaseUrl(service.type, service.baseUrl);
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.search !== '' || parsed.hash !== '') return null;
  return baseUrl;
}

/** fetch 设 redirect:'error' 遇跳转时抛的错：Node 报 fetch failed，原因链里写 unexpected redirect。 */
function isBlockedRedirect(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof current !== 'object' || current === null) return false;
    const message = (current as { message?: unknown }).message;
    if (typeof message === 'string' && /redirect/iu.test(message)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * 模型服务代发：插件只给设置里那项服务的编号、接口路径和请求体，地址、类型、密钥编号
 * 都由外壳按编号查；带密钥的服务在主进程解出明文、按类型补鉴权头，只 POST 到该服务自己
 * baseUrl 下这三个接口之一。回包只有状态码和回包内容，明文不回插件、不进日志。
 * 停用的服务不代发；跳转一律不跟，免得 307/308 把 x-api-key 明文带去第三方。
 */
async function runModelServicesCall(
  args: Readonly<Record<string, unknown>>,
  deps: HostBridgeDeps,
): Promise<ModelServicesCallResult> {
  const service = await modelServiceOf(args, deps);
  if (!service.enabled) return { ok: false, reason: '这个服务停用了' };
  const baseUrl = checkedBaseUrl(service);
  if (baseUrl === null) {
    return { ok: false, reason: '这个服务的地址不对：只许 http 或 https，不能带查询串或锚点' };
  }
  const rawPath = args['path'];
  const path = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!(MODEL_SERVICES_CALL_PATHS as readonly string[]).includes(path)) {
    return {
      ok: false,
      reason: '只许请求这三个模型接口：/embeddings、/chat/completions、/messages',
    };
  }
  // 设置里的 Anthropic 地址已剥掉结尾 /v1（normalizeBaseUrl 注释说请求时统一补），
  // 插件交的是逻辑路径 /messages，这里按服务类型补回 /v1/messages；OpenAI 兼容照旧。
  const apiPath = service.type === 'anthropic' && path === '/messages' ? '/v1/messages' : path;
  const body = args['body'];
  if (!isRecord(body)) return { ok: false, reason: '请求内容不对' };
  let apiKey = '';
  if (service.secretRef > 0) {
    const revealed = await deps.secretReveal({ secretRef: service.secretRef });
    if (!revealed.ok) {
      return {
        ok: false,
        reason:
          revealed.state === 'unconfigured'
            ? '还没存这个服务的密钥，先存好密钥再试'
            : '密钥解不开：可能换过系统或口令，重新存一次密钥再试',
      };
    }
    apiKey = revealed.plaintext;
  }
  // 地址只用设置里那一项：插件夹带 baseUrl 一律不认，也不会发到别处去。
  const url = baseUrl + apiPath;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (apiKey !== '') {
    if (service.type === 'anthropic') {
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      headers['authorization'] = `Bearer ${apiKey}`;
    }
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODEL_SERVICES_CALL_TIMEOUT_MS);
  (timer as { unref?: () => void }).unref?.();
  try {
    const response = await deps.fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
      // 跨源 307/308 时 Fetch 标准不会剥 x-api-key，密钥会明文发给第三方：跳转一律不跟。
      redirect: 'error',
    });
    if (!response.ok) {
      return { ok: false, reason: `服务商返回了 ${response.status}，没取到回话` };
    }
    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      // 回包不是 JSON：状态码照回，内容当没有。
      parsed = null;
    }
    return { ok: true, status: response.status, body: parsed };
  } catch (error) {
    if (isBlockedRedirect(error)) {
      return { ok: false, reason: '服务商要求跳转，为保护密钥没跟' };
    }
    return { ok: false, reason: '连不上这个服务，检查网络或服务地址' };
  } finally {
    clearTimeout(timer);
  }
}

async function run(request: HostAskRequest, deps: HostBridgeDeps): Promise<unknown> {
  const { args } = request;
  if (request.op === 'modelServicesCall') {
    return runModelServicesCall(args, deps);
  }
  if (request.op === 'modelServicesSecret') {
    return runModelServicesSecret(args, deps);
  }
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
      ((data: Uint8Array) => analyzeImageWithNative(data, electron.nativeImage));
    const analysis = await withTimeout(Promise.resolve().then(() => analyze(buffer)));
    return {
      width: analysis.width,
      height: analysis.height,
      color: analysis.color,
      style: analysis.style,
      thumbnail: analysis.thumbnail,
    };
  }
  if (request.op === 'canvasImport') {
    if (deps.canvasImport === undefined) throw new Error('画布导入能力还没接上');
    return deps.canvasImport({ canvas: text(args['canvas']) });
  }
  if (request.op === 'canvasExportFolder') {
    if (deps.canvasExport === undefined) throw new Error('画布导出能力还没接上');
    return deps.canvasExport({
      files: (Array.isArray(args['files']) ? args['files'] : []) as CanvasExportArgs['files'],
    });
  }
  if (request.op === 'taskHandoffFolder') {
    return taskHandoffHostOf(deps).folder(request.pluginId, {
      title: text(args['title']),
    });
  }
  if (request.op === 'taskHandoffWrite') {
    if (!isRecord(args['documents']) || !Array.isArray(args['files'])) {
      throw new Error('资料包文档和交付文件列表格式不对');
    }
    return taskHandoffHostOf(deps).write(request.pluginId, {
      token: text(args['token']),
      documents: args['documents'] as Record<string, string>,
      files: args['files'] as readonly { taskId: string; relative: string }[],
    });
  }
  if (request.op === 'taskHandoffSession') {
    return taskHandoffHostOf(deps).session({ taskId: text(args['taskId']) });
  }
  if (request.op === 'taskDeliveryFile') {
    const action = args['action'];
    if (action !== 'open' && action !== 'reveal' && action !== 'copyPath') {
      throw new Error('不认识这个交付文件动作');
    }
    return taskHandoffHostOf(deps).deliveryFile({
      taskId: text(args['taskId']),
      relative: text(args['relative']),
      action,
    });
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

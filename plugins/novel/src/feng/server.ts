/**
 * 风的插件后端接入：把 NovelService 接到风给插件的 ctx 上。
 *
 * - 数据：只经 ctx.fs() 读写 resources.dataDir 下的「写小说」文件夹（插件被禁止直接 import node:fs）。
 * - 模型：服务清单来自 model-services 插件（或设置里的 models.services），
 *   带密钥的服务请本体代发（host:modelServicesCall），插件拿不到密钥；免密服务插件直连。
 * - 界面：收 novel/command，经 novel/state 回执；生成中的流式片段经 novel/event 推。
 * - 日志：只发 plugin/log，交基座写，不碰 console。
 *
 * 这一层只用可擦除的 TS 语法（风开发时让 Node 直接剥类型运行，发版时 esbuild 打包）。
 */
import { join } from 'node:path';
import type {
  ModelCallPath,
  ModelGateway,
  ModelServiceInfo,
  HostCallResult,
} from '../llm/gateway.ts';
import { NovelService, type NovelEvent } from '../service/service.ts';
import { createDispatcher, type CallResponse } from '../service/channels.ts';
import type { Logger } from '../service/logger.ts';
import type { LlmFactory } from '../llm/types.ts';
import { NovelStore, type StoreFiles } from '../store/store.ts';
import {
  COMMAND_EVENT,
  LOG_EVENT,
  OP_CALL,
  OP_PART,
  PART_BYTES,
  PLUGIN_ID,
  PartBuffer,
  STATE_EVENT,
  STREAM_EVENT,
  isRecord,
  jsonBytes,
  splitText,
  validRequestId,
} from './protocol.ts';

/** 风的插件上下文里这一层用到的部分。 */
export interface FengCtx {
  on(type: string, listener: (payload: unknown) => void): unknown;
  emit(type: string, payload: unknown): void;
  effect?(fn: () => () => void, name?: string): unknown;
  fs?(scope?: unknown): ScopedFsLike;
  [service: string]: unknown;
}

/** ctx.fs() 里这一层用到的方法（和风 apps/base/src/kernel/capabilities.ts 的 ScopedFs 同名同形）。 */
export interface ScopedFsLike {
  readText(path: string): Promise<string>;
  writeTextAtomic(path: string, text: string): Promise<void>;
  list(path: string): Promise<string[]>;
  exists(path: string): Promise<boolean>;
  mkdir(path: string, options?: { readonly recursive?: boolean }): Promise<void>;
  remove(
    path: string,
    options?: { readonly recursive?: boolean; readonly force?: boolean },
  ): Promise<void>;
}

export type HostAsk = (op: string, args: Record<string, unknown>) => Promise<unknown>;

export interface FengResources {
  dataDir?: string;
  provide?: (name: string, impl: unknown) => unknown;
  askHost?: HostAsk;
  settingsService?: unknown;
  [key: string]: unknown;
}

export interface StartOptions {
  /** 请本体代办；server/index.mjs 用契约里的 askHost 包一层传进来。测试注入假的。 */
  askHost: HostAsk;
  /** 免密服务直连用的 fetch，默认 globalThis.fetch。 */
  fetch?: typeof fetch;
  /** 测试用：直接给存储文件，不走 ctx.fs。 */
  files?: StoreFiles;
  flushDelayMs?: number;
  saveIntervalMs?: number;
  /** 测试用：换掉模型客户端。 */
  llmFactory?: LlmFactory;
}

export interface NovelBackend {
  service: NovelService;
  store: NovelStore;
  dispose(): Promise<void>;
}

/** 数据文件夹名，放在风给插件的数据目录下。 */
export const DATA_FOLDER = '写小说';

/** 把 ScopedFs 包成存储要的四个方法。路径一律是数据文件夹下的相对路径。 */
export function scopedFiles(fs: ScopedFsLike, root: string): StoreFiles {
  const full = (rel: string) => {
    if (rel.split('/').some((seg) => seg === '..' || seg === ''))
      throw new Error(`路径不对：${rel}`);
    return join(root, ...rel.split('/'));
  };
  const parentOf = (rel: string) => {
    const i = rel.lastIndexOf('/');
    return i < 0 ? root : full(rel.slice(0, i));
  };
  return {
    async list(dir) {
      const path = full(dir);
      if (!(await fs.exists(path))) return [];
      return fs.list(path);
    },
    async read(rel) {
      const path = full(rel);
      if (!(await fs.exists(path))) return null;
      return fs.readText(path);
    },
    async write(rel, text) {
      await fs.mkdir(parentOf(rel), { recursive: true });
      await fs.writeTextAtomic(full(rel), text);
    },
    async remove(rel) {
      await fs.remove(full(rel), { recursive: false, force: true });
    },
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 把 model-services 的 list() 回包（或设置里 models.services 的原始值）认成服务清单。
 * 只取需要的字段，坏条目跳过；secretRef 只用来判断是不是免密，不往外传。
 */
export function servicesFrom(listed: unknown): ModelServiceInfo[] {
  const root = isRecord(listed) ? listed : {};
  let raw: unknown = Array.isArray(listed) ? listed : root['services'];
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = [];
    }
  }
  if (isRecord(raw) && Array.isArray(raw['services'])) raw = raw['services'];
  const keys = isRecord(root['keys']) ? root['keys'] : {};
  const out: ModelServiceInfo[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!isRecord(item)) continue;
    const id = text(item['id']);
    const type = item['type'];
    if (!id || seen.has(id) || (type !== 'anthropic' && type !== 'openai-compatible')) continue;
    seen.add(id);
    const keyless = item['secretRef'] === 0;
    const keyInfo = keys[id];
    const keyState = keyless
      ? 'optional'
      : isRecord(keyInfo) && typeof keyInfo['state'] === 'string'
        ? keyInfo['state']
        : 'unknown';
    out.push({
      id,
      name: text(item['name']) || id,
      type,
      baseUrl: text(item['baseUrl']).replace(/\/+$/u, ''),
      models: Array.isArray(item['models'])
        ? item['models'].filter((m): m is string => typeof m === 'string' && m.trim() !== '')
        : [],
      enabled: item['enabled'] !== false,
      keyless,
      keyState,
    });
  }
  return out;
}

/** 模型服务插件提供的服务名；清单里写在 optional，没装、关了写小说照样能开。 */
export const MODEL_SERVICES_SERVICE = 'model-services:service';

/**
 * 取可选服务：清单 optional 里的服务基座不 inject，直接读 ctx 的属性会抛
 * 「cannot get property … without inject」（走查 46、75：写小说因此拿不到模型服务）。
 * 先试直接取，抛了或没有就借基座的 reflect 按全名现取；都取不到给 null。
 */
export function optionalService(ctx: FengCtx, name: string): Record<string, unknown> | null {
  try {
    const direct = ctx[name];
    if (isRecord(direct)) return direct;
  } catch {
    // 没 inject 时直接取会抛，继续走 reflect。
  }
  try {
    const reflect = (ctx as { reflect?: unknown }).reflect;
    if (isRecord(reflect) && typeof reflect['get'] === 'function') {
      const value = (reflect['get'] as (name: string, strict: boolean) => unknown)(name, false);
      return isRecord(value) ? value : null;
    }
  } catch {
    // 服务这会儿不在（插件关了、还没起来）：当没有。
  }
  return null;
}

/** 模型网关：清单问 model-services（没装就读设置），请求请本体代发。 */
export function fengGateway(
  ctx: FengCtx,
  resources: FengResources,
  opts: StartOptions,
): ModelGateway {
  const settingsOf = () => {
    const injected = resources.settingsService;
    return isRecord(injected) ? injected : optionalService(ctx, 'settings:service');
  };
  const gateway: ModelGateway = {
    async services() {
      const models = optionalService(ctx, MODEL_SERVICES_SERVICE);
      if (models !== null && typeof models['list'] === 'function') {
        return servicesFrom(await (models['list'] as () => Promise<unknown>)());
      }
      const settings = settingsOf();
      if (settings && typeof settings['all'] === 'function') {
        const view = await (settings['all'] as () => Promise<unknown>)();
        const values = isRecord(view) && isRecord(view['values']) ? view['values'] : {};
        return servicesFrom({ services: values['models.services'] });
      }
      return [];
    },
    async hostCall(
      serviceId: string,
      path: ModelCallPath,
      body: Record<string, unknown>,
    ): Promise<HostCallResult> {
      try {
        const result = await opts.askHost('modelServicesCall', { serviceId, path, body });
        if (isRecord(result) && result['ok'] === true) {
          return {
            ok: true,
            status: typeof result['status'] === 'number' ? result['status'] : 200,
            body: result['body'],
          };
        }
        const reason =
          isRecord(result) && typeof result['reason'] === 'string'
            ? result['reason']
            : '没有收到回应';
        return { ok: false, reason };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },
  };
  const f =
    opts.fetch ??
    (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined);
  if (f) gateway.fetch = f;
  return gateway;
}

/** 日志交基座：发 plugin/log。附带的对象只取 message，免得把请求体整段写进日志。 */
export function fengLogger(ctx: FengCtx): Logger {
  const send = (level: string, msg: string, args: unknown[]) => {
    const extra = args
      .map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : ''))
      .filter(Boolean)
      .join('；');
    try {
      ctx.emit(LOG_EVENT, {
        type: LOG_EVENT,
        pluginId: PLUGIN_ID,
        level,
        message: extra ? `${msg}：${extra}` : msg,
      });
    } catch {
      // 日志发不出去不影响干活
    }
  };
  return {
    info: (m, ...a) => send('info', m, a),
    warn: (m, ...a) => send('warn', m, a),
    error: (m, ...a) => send('error', m, a),
  };
}

/** 发回执；太大就切段发。 */
export function emitReply(
  ctx: FengCtx,
  requestId: string,
  op: string,
  response: CallResponse,
): void {
  const state: Record<string, unknown> = { requestId, op, ...response };
  const whole = { type: STATE_EVENT, pluginId: PLUGIN_ID, state };
  if (jsonBytes(whole) <= PART_BYTES + 1024) {
    ctx.emit(STATE_EVENT, whole);
    return;
  }
  const parts = splitText(JSON.stringify(response));
  parts.forEach((data, index) => {
    ctx.emit(STATE_EVENT, {
      type: STATE_EVENT,
      pluginId: PLUGIN_ID,
      state: { requestId, op, ok: response.ok, part: { index, total: parts.length, data } },
    });
  });
}

/** 生成中的事件：正文片段本身也可能偏大，超了就拆成几条 delta。 */
export function emitStream(ctx: FengCtx, event: NovelEvent): void {
  const send = (e: NovelEvent) =>
    ctx.emit(STREAM_EVENT, { type: STREAM_EVENT, pluginId: PLUGIN_ID, event: e });
  if (event.type === 'delta' && jsonBytes(event) > PART_BYTES) {
    for (const piece of splitText(event.text)) send({ ...event, text: piece });
    return;
  }
  send(event);
}

/** 先把数据读进来、把服务建好。 */
async function boot(
  ctx: FengCtx,
  resources: FengResources,
  opts: StartOptions,
  logger: Logger,
): Promise<NovelBackend> {
  let files = opts.files;
  if (!files) {
    const dataDir = typeof resources.dataDir === 'string' ? resources.dataDir : '';
    if (!dataDir || typeof ctx.fs !== 'function')
      throw new Error('风没有给写小说插件数据文件夹，没法存稿');
    files = scopedFiles(ctx.fs(), join(dataDir, DATA_FOLDER));
  }
  const store = await NovelStore.load(files, {
    ...(opts.flushDelayMs !== undefined ? { flushDelayMs: opts.flushDelayMs } : {}),
    onFlushError: (e) => logger.error('存稿失败，下次改动时会再试', e),
  });
  for (const problem of store.loadProblems) logger.warn(problem);
  const service = new NovelService({
    store,
    models: fengGateway(ctx, resources, opts),
    emit: (e) => emitStream(ctx, e),
    logger,
    ...(opts.saveIntervalMs !== undefined ? { saveIntervalMs: opts.saveIntervalMs } : {}),
    ...(opts.llmFactory ? { llmFactory: opts.llmFactory } : {}),
  });
  return {
    service,
    store,
    async dispose() {
      const stopped = service.abortAll();
      if (stopped) logger.info(`插件卸载，停掉了 ${stopped} 个正在写的请求`);
      await store.close();
    },
  };
}

export interface AttachedNovel {
  /** 数据读完、能接命令时兑现；读失败时拒绝（命令会收到同样的错误）。 */
  ready: Promise<NovelBackend>;
  /** 摘掉监听，停掉在写的请求，把没写完的数据写盘。 */
  dispose(): Promise<void>;
}

/**
 * 挂上后端。监听立刻挂上（风的 apply 是同步的），读数据在后台进行，
 * 读完之前到的命令先等着，读完再处理。
 */
export function attachNovel(
  ctx: FengCtx,
  resources: FengResources,
  opts: StartOptions,
): AttachedNovel {
  const logger = fengLogger(ctx);
  const ready = boot(ctx, resources, opts, logger);
  ready.then(
    () => logger.info('写小说插件已启动'),
    (e) => logger.error('写小说插件没能读出稿子', e),
  );
  const parts = new PartBuffer();
  let disposed = false;

  const run = async (requestId: string, payload: Record<string, unknown>) => {
    let response: CallResponse;
    try {
      const backend = await ready;
      if (disposed) return;
      response = await createDispatcher(backend.service)({
        method: payload['method'],
        params: payload['params'],
      });
      if (!response.ok && response.error.kind === 'internal')
        logger.error(`${String(payload['method'])} 出错`, response.error.message);
    } catch (error) {
      response = {
        ok: false,
        error: {
          kind: 'internal',
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
    if (!disposed) emitReply(ctx, requestId, OP_CALL, response);
  };

  const onCommand = (raw: unknown) => {
    if (disposed || !isRecord(raw)) return;
    const requestId = raw['requestId'];
    if (!validRequestId(requestId)) return;
    const op = raw['op'];
    try {
      if (op === OP_CALL) {
        void run(requestId, raw);
        return;
      }
      if (op === OP_PART) {
        const index = raw['index'];
        const total = raw['total'];
        const data = raw['data'];
        if (typeof index !== 'number' || typeof total !== 'number' || typeof data !== 'string')
          throw new Error('分段格式不对');
        const whole = parts.add(requestId, index, total, data);
        if (whole === null) return;
        const payload: unknown = JSON.parse(whole);
        if (!isRecord(payload)) throw new Error('请求格式不对');
        void run(requestId, payload);
        return;
      }
      emitReply(ctx, requestId, String(op), {
        ok: false,
        error: { kind: 'user', message: '这个版本的写小说插件不认这个操作' },
      });
    } catch (error) {
      parts.drop(requestId);
      emitReply(ctx, requestId, String(op), {
        ok: false,
        error: { kind: 'user', message: error instanceof Error ? error.message : String(error) },
      });
    }
  };

  const stop = ctx.on(COMMAND_EVENT, onCommand);
  let closing: Promise<void> | null = null;
  return {
    ready,
    dispose() {
      if (closing) return closing;
      disposed = true;
      if (typeof stop === 'function') (stop as () => void)();
      closing = ready.then(
        (backend) => backend.dispose(),
        () => undefined,
      );
      return closing;
    },
  };
}

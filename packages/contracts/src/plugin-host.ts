/**
 * 插件宿主跨进程契约（M4-隔2 / 隔3）。
 *
 * 基座与每插件一个宿主进程之间只传可结构化克隆的消息：
 * 请求带 pluginId 与 requestId，事件带单调序号，错误统一走错误码表。
 * 这里只放类型与手写守卫，不引 schema 库，沿用 M1/M2 的写法。
 */

/** 插件执行体的宿主接口：同进程与每插件一进程共用这一组四方法。 */
export interface PluginHost {
  readonly pluginId: string;
  start(manifest: PluginManifestLike): Promise<void>;
  invoke(channel: string, payload?: unknown): Promise<unknown>;
  dispose(): Promise<void>;
  onCrash(handler: (error: unknown) => void): () => void;
}

/** 用最小结构避免契约层依赖完整 PluginManifest（宿主侧只需要这几项就能起插件）。 */
export interface PluginManifestLike {
  readonly id: string;
  readonly server: string;
  readonly requires: readonly string[];
  readonly provides: readonly string[];
}

export const HOST_REQUEST = 'host/request';
export const HOST_RESPONSE = 'host/response';
export const HOST_READY = 'host/ready';
export const HOST_EVENT = 'host/event';

export interface HostRequestMessage {
  readonly type: typeof HOST_REQUEST;
  readonly pluginId: string;
  readonly requestId: string;
  readonly channel: string;
  readonly payload?: unknown;
}

export interface HostFailure {
  readonly code: string;
  readonly message: string;
}

export interface HostResponseMessage {
  readonly type: typeof HOST_RESPONSE;
  readonly pluginId: string;
  readonly requestId: string;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: HostFailure;
}

export interface HostReadyMessage {
  readonly type: typeof HOST_READY;
  readonly pluginId: string;
  readonly pid: number;
}

export interface HostEventMessage {
  readonly type: typeof HOST_EVENT;
  readonly pluginId: string;
  /** 单调序号：基座发现断裂就重订阅一次并留痕，不保证跨崩溃投递。 */
  readonly seq: number;
  readonly event: string;
  readonly payload: unknown;
}

export type HostMessage =
  HostRequestMessage | HostResponseMessage | HostReadyMessage | HostEventMessage;

export const HOST_ERROR_TIMEOUT = 'HOST_RPC_TIMEOUT';
export const HOST_ERROR_GONE = 'HOST_GONE';
export const HOST_ERROR_NO_SERVICE = 'NO_SUCH_SERVICE';
export const HOST_ERROR_UNCLONEABLE = 'UNCLONEABLE_ARGUMENT';
export const HOST_ERROR_START_FAILED = 'HOST_START_FAILED';
export const HOST_ERROR_DISABLED = 'PLUGIN_DISABLED';

/** 所有跨进程错误码都出自这张表，界面按码取文案。 */
export const HOST_ERROR_CODES: readonly string[] = [
  HOST_ERROR_TIMEOUT,
  HOST_ERROR_GONE,
  HOST_ERROR_NO_SERVICE,
  HOST_ERROR_UNCLONEABLE,
  HOST_ERROR_START_FAILED,
  HOST_ERROR_DISABLED,
];

/**
 * 单次跨进程调用上限：取 spike 实测（fork→ready 中位 58ms、热重载中位 43ms）
 * 之上、界面能感知的等待（2 秒）之内。集中在这里，宿主与插件侧共用。
 */
export const HOST_RPC_TIMEOUT_MS = 1500;
/** 宿主崩溃后退避重拉的基础间隔与上限，连续失败达上限即停用该插件。 */
export const HOST_RESTART_BASE_MS = 200;
export const HOST_RESTART_MAX_MS = 1600;
export const HOST_RESTART_MAX_ATTEMPTS = 3;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function hasPayload(record: Record<string, unknown>): record is Record<string, unknown> & {
  payload: unknown;
} {
  return 'payload' in record;
}

export function isHostFailure(value: unknown): value is HostFailure {
  return isRecord(value) && isNonEmptyString(value['code']) && isNonEmptyString(value['message']);
}

export function parseHostRequest(value: unknown): HostRequestMessage | null {
  if (!isRecord(value) || value['type'] !== HOST_REQUEST) {
    return null;
  }
  const { pluginId, requestId, channel } = value;
  if (!isNonEmptyString(pluginId) || !isNonEmptyString(requestId) || !isNonEmptyString(channel)) {
    return null;
  }
  return {
    type: HOST_REQUEST,
    pluginId,
    requestId,
    channel,
    ...(hasPayload(value) ? { payload: value.payload } : {}),
  };
}

export function parseHostResponse(value: unknown): HostResponseMessage | null {
  if (!isRecord(value) || value['type'] !== HOST_RESPONSE) {
    return null;
  }
  const { pluginId, requestId, ok } = value;
  if (!isNonEmptyString(pluginId) || !isNonEmptyString(requestId) || typeof ok !== 'boolean') {
    return null;
  }
  const rawError = value['error'];
  if (rawError !== undefined && !isHostFailure(rawError)) {
    return null;
  }
  if (ok === true && rawError !== undefined) {
    return null;
  }
  if (ok === false && rawError === undefined) {
    return null;
  }
  return {
    type: HOST_RESPONSE,
    pluginId,
    requestId,
    ok,
    ...(hasPayload(value) ? { result: value.payload } : {}),
    ...(rawError === undefined ? {} : { error: rawError }),
  };
}

export function parseHostReady(value: unknown): HostReadyMessage | null {
  if (!isRecord(value) || value['type'] !== HOST_READY) {
    return null;
  }
  const { pluginId, pid } = value;
  if (!isNonEmptyString(pluginId) || typeof pid !== 'number' || !Number.isInteger(pid)) {
    return null;
  }
  return { type: HOST_READY, pluginId, pid };
}

export function parseHostEvent(value: unknown): HostEventMessage | null {
  if (!isRecord(value) || value['type'] !== HOST_EVENT) {
    return null;
  }
  const { pluginId, seq, event } = value;
  if (
    !isNonEmptyString(pluginId) ||
    typeof seq !== 'number' ||
    !Number.isInteger(seq) ||
    seq < 1 ||
    !isNonEmptyString(event) ||
    !hasPayload(value)
  ) {
    return null;
  }
  return { type: HOST_EVENT, pluginId, seq, event, payload: value.payload };
}

/**
 * 插件往基座日志里写一行：插件不许直接用 console（规范检查拦着），要留痕就发这个事件，
 * 基座按级别写进自己的日志，写之前照常抹掉密钥。只给人排查用，不进审计、不推给界面。
 */
export const PLUGIN_LOG_EVENT = 'plugin/log';

export type PluginLogLevel = 'info' | 'warn' | 'error';

export interface PluginLogEvent {
  readonly type: typeof PLUGIN_LOG_EVENT;
  readonly pluginId: string;
  readonly level: PluginLogLevel;
  readonly message: string;
}

export function parsePluginLogEvent(value: unknown): PluginLogEvent | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const { pluginId, level, message } = record;
  if (
    record['type'] !== PLUGIN_LOG_EVENT ||
    typeof pluginId !== 'string' ||
    pluginId.trim() === '' ||
    (level !== 'info' && level !== 'warn' && level !== 'error') ||
    typeof message !== 'string' ||
    message.trim() === ''
  ) {
    return null;
  }
  return { type: PLUGIN_LOG_EVENT, pluginId, level, message };
}

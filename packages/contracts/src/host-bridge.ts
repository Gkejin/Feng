/**
 * 插件请本体代办：插件的后端跑在基座里，碰不到只有本体（Electron 主进程）才有的能力，
 * 比如弹另存为、选文件夹。插件发一条 host/request，基座按插件清单 permissions 里写的
 * `host:<能力>` 核过再转给本体；本体办完用 host/reply 回给发请求的那个插件。没写的能力基座直接回拒绝。
 * 请求和回包按 requestId 对上，插件这边用 askHost 发、等回包，超时算失败。
 */

export const HOST_REQUEST_EVENT = 'host/request';
export const HOST_REPLY_EVENT = 'host/reply';

/** 本体能代办的事。加一样就在这里加一行，再在本体里写它怎么办。 */
export const HOST_CAPABILITIES = {
  /** 弹另存为，把一段文字写进用户选的位置，写完在资源管理器里选中它。 */
  saveTextFile: 'saveFile',
  /** 弹选文件夹，回选中的位置。 */
  pickFolder: 'pickFolder',
  /** 在资源管理器里打开一个文件夹或选中一个文件。 */
  revealPath: 'revealPath',
  /** 分析一张图片，回宽高、主色、风格和缩略图；图片用 base64 或受限字节数组传入。 */
  analyzeImage: 'analyzeImage',
  /**
   * 模型服务密钥：外壳代办查状态、清除、测连通；明文只在外壳主进程内存里用一下，
   * 不回插件、不进日志。setKey 不走这里。
   */
  modelServicesSecret: 'modelServicesSecret',
} as const;

export type HostOp = keyof typeof HOST_CAPABILITIES;

export interface HostAskRequest {
  readonly type: typeof HOST_REQUEST_EVENT;
  readonly pluginId: string;
  readonly requestId: string;
  readonly op: HostOp;
  readonly args: Readonly<Record<string, unknown>>;
}

export interface HostAskReply {
  readonly requestId: string;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isHostOp(value: unknown): value is HostOp {
  return typeof value === 'string' && Object.hasOwn(HOST_CAPABILITIES, value);
}

/** 清单里要写的那一项：`host:saveFile` 这种。 */
export function hostPermissionOf(op: HostOp): string {
  return `host:${HOST_CAPABILITIES[op]}`;
}

export function parseHostAskRequest(value: unknown): HostAskRequest | null {
  if (!isRecord(value) || value['type'] !== HOST_REQUEST_EVENT) return null;
  const { pluginId, requestId, op, args } = value;
  if (typeof pluginId !== 'string' || pluginId === '') return null;
  if (typeof requestId !== 'string' || requestId === '') return null;
  if (!isHostOp(op)) return null;
  return {
    type: HOST_REQUEST_EVENT,
    pluginId,
    requestId,
    op,
    args: isRecord(args) ? args : {},
  };
}

export function parseHostAskReply(value: unknown): HostAskReply | null {
  if (!isRecord(value)) return null;
  const { requestId, ok, result, error } = value;
  if (typeof requestId !== 'string' || typeof ok !== 'boolean') return null;
  return {
    requestId,
    ok,
    ...(result === undefined ? {} : { result }),
    ...(typeof error === 'string' ? { error } : {}),
  };
}

interface EventContext {
  on(event: string, listener: (payload: unknown) => void): () => void;
  emit(event: string, payload: Record<string, unknown>): void;
}

let sequence = 0;

/**
 * 插件后端请本体办一件事，等回包。本体办不成、没声明能力、超时，都抛出一句人话。
 * 用户在另存为里点了取消不算失败：回 { canceled: true }。
 */
export function askHost(
  ctx: EventContext,
  op: HostOp,
  args: Record<string, unknown>,
  timeoutMs = 10 * 60_000,
): Promise<unknown> {
  sequence += 1;
  const requestId = `host-${Date.now().toString(36)}-${sequence}`;
  return new Promise((resolve, reject) => {
    const off = ctx.on(HOST_REPLY_EVENT, (payload) => {
      const reply = parseHostAskReply(payload);
      if (reply?.requestId !== requestId) return;
      clearTimeout(timer);
      off();
      if (reply.ok) resolve(reply.result);
      else reject(new Error(reply.error ?? '风的本体没办成'));
    });
    const timer = setTimeout(() => {
      off();
      reject(new Error('等风的本体回话超时了'));
    }, timeoutMs);
    (timer as { unref?: () => void }).unref?.();
    ctx.emit(HOST_REQUEST_EVENT, { type: HOST_REQUEST_EVENT, requestId, op, args });
  });
}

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
  /** 画布导入：弹窗选图片，拷进指定画布的「素材」文件夹，回相对路径和能读到的宽高。 */
  canvasImport: 'canvasImport',
  /** 画布导出：弹窗选文件夹，把图片按安全文件名写进去，写完打开那个文件夹。 */
  canvasExportFolder: 'canvasExportFolder',
  /**
   * 模型服务密钥：外壳代办查状态、清除、测连通；明文只在外壳主进程内存里用一下，
   * 不回插件、不进日志。setKey 不走这里。
   */
  modelServicesSecret: 'modelServicesSecret',
  /**
   * 模型服务代发：插件拿不到密钥明文，带密钥的服务由外壳按服务编号从设置里取地址、类型、
   * 密钥编号，在主进程解出明文、补鉴权头，只 POST 到该服务自己地址下的白名单接口；
   * 只回状态码和回包，明文不回插件、不进日志。免密服务插件自己直发，不走这里。
   */
  modelServicesCall: 'modelServicesCall',
  /**
   * 任务资料包：外壳弹目录选择并给一次性 token；写盘、读会话状态、处理交付文件都凭这个 token，
   * 插件自己给不了绝对目标路径。四项权限名与 op 同名，清单里写 host:<同名>。
   */
  taskHandoffFolder: 'taskHandoffFolder',
  taskHandoffWrite: 'taskHandoffWrite',
  taskHandoffSession: 'taskHandoffSession',
  taskDeliveryFile: 'taskDeliveryFile',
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

/** 外壳代发模型请求只许打这三个接口，都在该服务自己的 baseUrl 下面。 */
export const MODEL_SERVICES_CALL_PATHS = ['/embeddings', '/chat/completions', '/messages'] as const;
export type ModelServicesCallPath = (typeof MODEL_SERVICES_CALL_PATHS)[number];

/** modelServicesCall：只给设置里那项服务的编号、接口路径和请求体，地址与鉴权头由外壳补。 */
export interface ModelServicesCallArgs {
  readonly serviceId: string;
  readonly path: ModelServicesCallPath;
  readonly body: Readonly<Record<string, unknown>>;
}
/** 办成了回状态码和回包；办不成回人话原因，里面绝没有密钥明文。 */
export type ModelServicesCallResult =
  | { readonly ok: true; readonly status: number; readonly body: unknown }
  | { readonly ok: false; readonly reason: string };

/** taskHandoffFolder：选交接资料包根目录，可给对话框一个标题。 */
export interface TaskHandoffFolderArgs {
  readonly title?: string;
}
/** 用户点了取消时回这个；否则回根目录和一次性 token。 */
export interface TaskHandoffFolderResult {
  readonly folder: string;
  readonly token: string;
}
export interface TaskHandoffCanceled {
  readonly canceled: true;
}

/** 写进资料包的四份文档，只认这四个固定键，多出来的键由外壳拒掉。 */
export type TaskHandoffDocumentName = '任务卡.md' | '会话.md' | '交付清单.md' | '相关记忆.md';
export const TASK_HANDOFF_DOCUMENT_NAMES: readonly TaskHandoffDocumentName[] = [
  '任务卡.md',
  '会话.md',
  '交付清单.md',
  '相关记忆.md',
];

/** 待拷文件只给任务编号和清单里的相对路径，绝对位置由外壳校验后拼。 */
export interface TaskHandoffFileRef {
  readonly taskId: string;
  readonly relative: string;
}
/** taskHandoffWrite：token 绑插件、一次性；documents 的键限定如上。 */
export interface TaskHandoffWriteArgs {
  readonly token: string;
  readonly documents: Readonly<Record<string, string>>;
  readonly files: readonly TaskHandoffFileRef[];
}
export interface TaskHandoffWriteResult {
  readonly folder: string;
  readonly copied: readonly string[];
  readonly missing: readonly string[];
}

/** taskHandoffSession：插件只能给任务编号，外壳自己从任务板快照取会话。 */
export interface TaskHandoffSessionArgs {
  readonly taskId: string;
}
/** run 是 JSON 安全的 render-run 状态；读不到或超时时为 null（null 也是 unknown 的一种）。 */
export interface TaskHandoffSessionResult {
  readonly run: unknown;
}

/** taskDeliveryFile：交付文件的打开/定位/复制路径，drag 不在这条能力里。 */
export interface TaskDeliveryFileArgs {
  readonly taskId: string;
  readonly relative: string;
  readonly action: 'open' | 'reveal' | 'copyPath';
}
export type TaskDeliveryFileResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** canvasImport：只给画布名；数据文件夹、素材路径和绝对路径都由外壳自己算。 */
export interface CanvasImportArgs {
  readonly canvas: string;
}
/** 拷进素材的那一份：相对路径 + nativeImage 能读到的宽高（svg 往往读不到，就不给）。 */
export interface CanvasImportFile {
  readonly relative: string;
  readonly width?: number;
  readonly height?: number;
}
/** 没拷的：原文件名和原因（符号链接、超 20 张、单张超 50 MB 等）。 */
export interface CanvasImportSkipped {
  readonly name: string;
  readonly reason: string;
}
export interface CanvasImportResult {
  readonly files: readonly CanvasImportFile[];
  readonly skipped: readonly CanvasImportSkipped[];
}
/** 对话框点了取消。 */
export interface CanvasImportCanceled {
  readonly canceled: true;
}

/** canvasExportFolder：只给文件名和 base64，目标文件夹由外壳弹窗选。 */
export interface CanvasExportFile {
  readonly fileName: string;
  readonly base64: string;
}
export interface CanvasExportArgs {
  readonly files: readonly CanvasExportFile[];
}
/** 没写成的：原文件名和原因（非法名、超时、单张超大等）。 */
export interface CanvasExportFailed {
  readonly fileName: string;
  readonly reason: string;
}
export interface CanvasExportResult {
  readonly folder: string;
  readonly written: readonly string[];
  readonly failed: readonly CanvasExportFailed[];
}
/** 用户在选文件夹对话框里点了取消。 */
export interface CanvasExportCanceled {
  readonly canceled: true;
}

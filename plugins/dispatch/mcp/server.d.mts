/** 一条管道命令是不是会写任务中心/派活的命令（这些超时后可能照样生效）。 */
export declare function isWriteCenterCommand(command: unknown): boolean;

/** 管道命令超时：写命令回「可能已生效」并带请求号，其余照原文案报超时。 */
export declare function timeoutError(
  command: unknown,
  timeoutMs: number,
): Error & { writeTimeout?: boolean; requestId?: string };

/** 前一条命令等不到回话、连接被作废时，同连接上还在等的命令收到的话。 */
export declare const UNCERTAIN_TEXT: string;

/** 管道断了要不要换新连接重发：可能已生效的只重发带请求号的和查资料库。 */
export declare function shouldResend(error: unknown, command: unknown): boolean;

/** 连上的一根任务中心管道：发命令、关连接。 */
export interface PipeLink {
  sendCommand(command: unknown): Promise<unknown>;
  close(): void;
}

/**
 * 连一根任务中心管道：path 不给（或空串）就照 FENG_MCP_PIPE、基座地址文件、数据文件夹算默认路径；
 * onclose 在管道断开时被叫一声；token 空串表示这条管道不验令牌。
 */
export declare function connectPipeBridge(
  path: string | undefined,
  onclose?: (() => void) | null,
  token?: string,
): Promise<PipeLink>;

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

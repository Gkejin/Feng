import {
  TASK_MCP_PROTOCOL,
  isTaskMcpCommand,
  isTaskMcpGeminiCommand,
  isTaskMcpKnowledgeCommand,
  taskMcpPipeName,
  type TaskMcpGeminiCommand,
  type TaskMcpKnowledgeCommand,
} from './mcp-bridge.js';

/** 一条管道消息最多多少字节；超了当场断开，不在内存里攒。 */
export const TASK_MCP_MESSAGE_MAX_BYTES = 1024 * 1024;

/** 管道名可以按环境变量改：端到端测试各给一个，免得测试里的风和用户正开着的风抢。 */
export const TASK_MCP_PIPE_ENV = 'FENG_MCP_PIPE';

/**
 * 管道名默认按主机和用户算，同一台电脑上开着的风都用这一个；给了环境变量就用它。
 * 名字不是凭据，不能单靠它授权（见 taskMcpPipeName 的说明）。
 */
export function resolveTaskMcpPipePath(override: string | undefined, identity: string): string {
  if (typeof override === 'string' && override !== '') return override;
  return taskMcpPipeName(identity);
}

/** 管道已经被别的后台占着：基座和外壳记同一行日志，别再说成「开好了」。 */
export function taskMcpPipeBusyNote(path: string): string {
  return `任务中心管道 ${path} 已有后台在用这个管道，这一趟不开管道。`;
}

/** 抢同一条管道时 Node 报的两种错都算「已被占用」：名字已经在、或者没权限建同名实例。 */
export function isTaskMcpPipeBusyError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as Record<string, unknown>)['code'];
  return code === 'EADDRINUSE' || code === 'EACCES';
}

/** 管道这一头用得上的最小接口：net.Socket 设成 utf8 编码后直接传进来。 */
export interface TaskMcpPipeSocket {
  readonly destroyed: boolean;
  write(text: string): void;
  destroy(): void;
  on(event: 'data', listener: (chunk: string) => void): void;
  on(event: 'error', listener: () => void): void;
}

export interface TaskMcpPipeHandlers {
  /** 任务清单、派活、群消息这些插件命令。 */
  readonly sendCommand: (command: unknown) => Promise<unknown>;
  /** 搜索笔记、读原文：只有外壳答得了。 */
  readonly knowledge?: ((command: TaskMcpKnowledgeCommand) => Promise<unknown>) | undefined;
  /** 交给 Gemini 网页版：只有外壳答得了。 */
  readonly gemini?: ((command: TaskMcpGeminiCommand) => Promise<unknown>) | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function writeLine(socket: TaskMcpPipeSocket, message: Record<string, unknown>): void {
  socket.write(`${JSON.stringify({ protocol: TASK_MCP_PROTOCOL, ...message })}\n`);
}

/**
 * 一条管道连接的处理：一行一个 JSON，按 id 配回包。
 * 外壳和基座各开自己的 net.Server，收下连接后都交给这一份，免得协议写两遍。
 */
export function serveTaskMcpConnection(
  socket: TaskMcpPipeSocket,
  handlers: TaskMcpPipeHandlers,
): void {
  const encoder = new TextEncoder();
  let buffer = '';
  let queue: Promise<void> = Promise.resolve();
  socket.on('error', () => socket.destroy());
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    if (encoder.encode(buffer).length > TASK_MCP_MESSAGE_MAX_BYTES) {
      socket.destroy();
      return;
    }
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    queue = queue.then(async () => {
      for (const line of lines) {
        if (socket.destroyed) return;
        if (line.trim() === '') continue;
        let request: unknown;
        try {
          request = JSON.parse(line);
        } catch {
          writeLine(socket, { id: '', ok: false, error: 'JSON 格式不对' });
          continue;
        }
        const record = isRecord(request) ? request : {};
        const id = typeof record['id'] === 'string' ? record['id'] : '';
        const command = record['command'];
        const knowledge = isTaskMcpKnowledgeCommand(command) ? command : null;
        const gemini = isTaskMcpGeminiCommand(command) ? command : null;
        if (
          record['protocol'] !== TASK_MCP_PROTOCOL ||
          id === '' ||
          (knowledge === null && gemini === null && !isTaskMcpCommand(command))
        ) {
          writeLine(socket, { id, ok: false, error: '不是允许的任务中心命令' });
          continue;
        }
        try {
          if (knowledge !== null && handlers.knowledge === undefined) {
            throw new Error('这个版本的风还查不了知识库');
          }
          if (gemini !== null && handlers.gemini === undefined) {
            throw new Error('这个版本的风还接不了 Gemini');
          }
          const result =
            knowledge !== null && handlers.knowledge !== undefined
              ? await handlers.knowledge(knowledge)
              : gemini !== null && handlers.gemini !== undefined
                ? await handlers.gemini(gemini)
                : await handlers.sendCommand(command);
          writeLine(socket, { id, ok: true, result });
        } catch (error) {
          writeLine(socket, {
            id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    });
  });
}

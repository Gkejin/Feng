import { createServer, type Server, type Socket } from 'node:net';
import { hostname, userInfo } from 'node:os';
import {
  TASK_MCP_PIPE_ENV,
  isTaskMcpPipeBusyError,
  resolveTaskMcpPipePath,
  serveTaskMcpConnection,
  taskMcpPipeBusyNote,
  type TaskMcpGeminiCommand,
  type TaskMcpKnowledgeCommand,
} from '@feng/contracts';
import type { ShellCommand } from './base-events';

export interface TaskMcpPipe {
  readonly path: string;
  close(): Promise<void>;
}

/**
 * 管道名默认按主机和用户算，同一台电脑上开着的风都用这一个；给了 FENG_MCP_PIPE 就用它。
 * 端到端测试每次起应用都给一个自己的，免得测试里的风和用户正开着的风抢同一个管道，
 * 把测试的任务写进用户真的任务中心（2026-12-01 查出来的）。
 */
export function currentTaskMcpPipePath(): string {
  return resolveTaskMcpPipePath(
    process.env[TASK_MCP_PIPE_ENV],
    `${hostname()}\\${userInfo().username}`,
  );
}

export async function startTaskMcpPipe(
  sendCommand: (command: ShellCommand) => Promise<unknown>,
  options: {
    path?: string;
    platform?: NodeJS.Platform;
    /** 搜索笔记、读原文：外壳自己答，不转给插件。 */
    knowledge?: (command: TaskMcpKnowledgeCommand) => Promise<unknown>;
    /** 交给 Gemini 网页版、取它的回答：外壳自己的 Gemini 窗口答，不转给插件。 */
    gemini?: (command: TaskMcpGeminiCommand) => Promise<unknown>;
    /** 管道被占时记一行日志；默认写 stderr。 */
    log?: (message: string) => void;
  } = {},
): Promise<TaskMcpPipe> {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') {
    throw new Error('任务中心 MCP 管道只支持 Windows');
  }
  const path = options.path ?? currentTaskMcpPipePath();
  const log = options.log ?? ((message: string) => console.warn(message));
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    serveTaskMcpConnection(socket, {
      sendCommand: (command) => sendCommand(command as ShellCommand),
      knowledge: options.knowledge,
      gemini: options.gemini,
    });
    socket.on('close', () => sockets.delete(socket));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    if (isTaskMcpPipeBusyError(error)) {
      // 不能静默成功：以前这里直接返回一个什么都不做的空壳，MCP 以为连上了，命令发进去没人处理。
      log(taskMcpPipeBusyNote(path));
      return { path, close: () => Promise.resolve() };
    }
    throw error;
  }
  return {
    path,
    async close() {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

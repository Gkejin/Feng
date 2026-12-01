import { createServer, type Server, type Socket } from 'node:net';
import { hostname, userInfo } from 'node:os';
import {
  TASK_MCP_PROTOCOL,
  isTaskMcpCommand,
  isTaskMcpGeminiCommand,
  isTaskMcpKnowledgeCommand,
  taskMcpPipeName,
  type TaskMcpGeminiCommand,
  type TaskMcpKnowledgeCommand,
} from '@feng/contracts';
import type { ShellCommand } from './base-events';

const MAX_MESSAGE_BYTES = 1024 * 1024;

export interface TaskMcpPipe {
  readonly path: string;
  close(): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 管道名默认按主机和用户算，同一台电脑上开着的风都用这一个；给了 FENG_MCP_PIPE 就用它。
 * 端到端测试每次起应用都给一个自己的，免得测试里的风和用户正开着的风抢同一个管道，
 * 把测试的任务写进用户真的任务中心（2026-12-01 查出来的）。
 */
export function currentTaskMcpPipePath(): string {
  const override = process.env['FENG_MCP_PIPE'];
  if (typeof override === 'string' && override !== '') return override;
  return taskMcpPipeName(`${hostname()}\\${userInfo().username}`);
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
  } = {},
): Promise<TaskMcpPipe> {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') {
    throw new Error('任务中心 MCP 管道只支持 Windows');
  }
  const path = options.path ?? currentTaskMcpPipePath();
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    let buffer = '';
    let queue = Promise.resolve();
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > MAX_MESSAGE_BYTES) {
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
            socket.write(
              `${JSON.stringify({ protocol: TASK_MCP_PROTOCOL, id: '', ok: false, error: 'JSON 格式不对' })}\n`,
            );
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
            socket.write(
              `${JSON.stringify({ protocol: TASK_MCP_PROTOCOL, id, ok: false, error: '不是允许的任务中心命令' })}\n`,
            );
            continue;
          }
          try {
            if (knowledge !== null && options.knowledge === undefined) {
              throw new Error('这个版本的风还查不了知识库');
            }
            if (gemini !== null && options.gemini === undefined) {
              throw new Error('这个版本的风还接不了 Gemini');
            }
            const result =
              knowledge !== null && options.knowledge !== undefined
                ? await options.knowledge(knowledge)
                : gemini !== null && options.gemini !== undefined
                  ? await options.gemini(gemini)
                  : await sendCommand(command as ShellCommand);
            socket.write(
              `${JSON.stringify({ protocol: TASK_MCP_PROTOCOL, id, ok: true, result })}\n`,
            );
          } catch (error) {
            socket.write(
              `${JSON.stringify({
                protocol: TASK_MCP_PROTOCOL,
                id,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              })}\n`,
            );
          }
        }
      });
    });
    socket.on('error', () => socket.destroy());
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
    if (isRecord(error) && error['code'] === 'EADDRINUSE') {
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

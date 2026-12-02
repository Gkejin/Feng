import { hostname, userInfo } from 'node:os';
import { TASK_MCP_PIPE_ENV, resolveTaskMcpPipePath } from '@feng/contracts';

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

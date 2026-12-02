import { hostname, userInfo } from 'node:os';
import { clientTaskMcpPipePath, TASK_MCP_PIPE_ENV } from '@feng/contracts';

/**
 * 外壳这边认的管道：给了环境变量就用它，其次照基座地址文件里记的实际管道，
 * 都没有才按主机、用户和数据文件夹算。没设 FENG_DATA_DIR 的进程也能连上正在跑的风。
 * 端到端测试每次起应用都给一个自己的，免得测试里的风和用户正开着的风抢同一条管道。
 */
export async function currentTaskMcpPipePath(dataRoot?: string): Promise<string> {
  const root = dataRoot ?? shellDataRoot();
  return await clientTaskMcpPipePath(
    process.env[TASK_MCP_PIPE_ENV],
    `${hostname()}\\${userInfo().username}`,
    root,
  );
}

/** 外壳自己的数据文件夹：环境变量给的；没有就 undefined（退回按主机和用户算）。 */
function shellDataRoot(): string | undefined {
  const value = (process.env['FENG_DATA_DIR'] ?? '').trim();
  return value === '' ? undefined : value;
}

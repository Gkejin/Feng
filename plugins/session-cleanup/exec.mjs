/**
 * 辅助蜂群会话清理插件的真机执行器。
 * 只放在插件根目录：server 端点拿入口注入的受控 exec，不直接碰子进程。
 */
import process from 'node:process';

export const CLEANUP_PROCESS_TIMEOUT_MS = 30_000;

/** 把基座的 exec.run 适配成清理命令用的执行器：程序、参数、超时不变。 */
export function createProcessExecutor(exec) {
  return function executor(program, args, options = {}) {
    const timeoutMs =
      typeof options?.timeoutMs === 'number' ? options.timeoutMs : CLEANUP_PROCESS_TIMEOUT_MS;
    return Promise.resolve()
      .then(() => {
        if (typeof exec?.run !== 'function') {
          throw new Error('会话清理缺少受控命令执行接口 resources.exec');
        }
        // execPath 在壳里是 Electron 可执行文件；带一个 .cjs 参数时要按 Node 模式跑，
        // 否则它会把脚本当应用入口挂住，清理命令永远不返回。
        // 同时插件只管理三家帮手对话，不处理临时目录，设 PAI_CLEAN_SKIP_TEMP=1 跳过扫描系统 %TEMP%。
        return exec.run(program, [...args], {
          timeoutMs,
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: '1',
            PAI_CLEAN_SKIP_TEMP: '1',
          },
        });
      })
      .then((result) => ({
        stdout: typeof result?.stdout === 'string' ? result.stdout : '',
        stderr: typeof result?.stderr === 'string' ? result.stderr : '',
        exitCode: typeof result?.code === 'number' ? result.code : -1,
        timedOut: result?.timedOut === true,
      }));
  };
}

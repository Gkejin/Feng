/* global process, URL */
/**
 * 自建辅助蜂群「风」的成员启动配置（纯函数）：用当前 Node 跑风自己的 ACP 端（agent/acp-agent.mjs），
 * 驱动按 ACP 跟它说话，它每一轮再起一次风的命令行（apps/风/src/cli.ts）。
 * 本模块不启动进程、不读设置文件、不碰风的会话目录。
 */
import { fileURLToPath } from 'node:url';

/** 风的 ACP 端：它是成员进程，不在插件宿主里跑，所以放在 agent/ 里，和插件代码分开。 */
export const ACP_AGENT_ENTRY = fileURLToPath(new URL('./agent/acp-agent.mjs', import.meta.url));

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 起风这个成员的程序和参数。话、会话编号、工作目录都经 ACP 交（session/new、session/prompt），不拼进启动参数。
 * 用户在模型服务里给风选了模型时，外壳经基座交来四个 FENG_MODEL_* 变量，只并进这一个成员进程。
 */
export function buildFengLaunch(options = {}) {
  const opts = isRecord(options) ? options : {};
  const env = isRecord(opts.env)
    ? Object.fromEntries(
        Object.entries(opts.env).filter(
          ([key, value]) => typeof key === 'string' && typeof value === 'string' && value !== '',
        ),
      )
    : {};
  return {
    command: process.execPath,
    args: [ACP_AGENT_ENTRY],
    ...(Object.keys(env).length > 0 ? { env } : {}),
  };
}

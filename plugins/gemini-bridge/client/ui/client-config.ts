/**
 * 给别的 AI 客户端的连接器配置：启动配置整份由插件后端给（状态里的 connectorLaunch），
 * 这里只排成客户端能直接贴的 JSON 和 TOML，不自己拼路径。纯函数，单测直接引这份。
 * 规格见记忆仓库 项目/风/调研/界面参考/Gemini设置接连接器/Gemini设置接连接器.md「配置框里是什么」。
 */

/** 连接器怎么起：风自己的程序当 Node 跑连接器入口，环境变量带风的数据文件夹。 */
export interface ConnectorLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** 服务名：和风派活给会话挂的那个、已有的配置同名，工具名不变。 */
export const SERVER_NAME = 'gemini';

/** 从状态帧里读启动配置；没带或形状不对（老后端）回 null，界面就不显示这一块。 */
export function launchOf(value: unknown): ConnectorLaunch | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const command = record['command'];
  const args = record['args'];
  if (typeof command !== 'string' || command === '') return null;
  if (!Array.isArray(args) || !args.every((item): item is string => typeof item === 'string')) {
    return null;
  }
  const rawEnv = record['env'];
  const env: Record<string, string> = {};
  if (typeof rawEnv === 'object' && rawEnv !== null && !Array.isArray(rawEnv)) {
    for (const [key, item] of Object.entries(rawEnv as Record<string, unknown>)) {
      if (typeof item === 'string') env[key] = item;
    }
  }
  return { command, args, env };
}

/** Claude Code、Antigravity 这类认的 JSON：mcpServers 下一项；反斜杠由 JSON.stringify 转义。 */
export function jsonConfig(launch: ConnectorLaunch): string {
  const server =
    Object.keys(launch.env).length === 0
      ? { command: launch.command, args: launch.args }
      : { command: launch.command, args: launch.args, env: launch.env };
  return JSON.stringify({ mcpServers: { [SERVER_NAME]: server } }, null, 2);
}

/** TOML 字符串：能用单引号字面量就用（Windows 路径不用转义）；带单引号或换行退回双引号转义写法。 */
export function tomlString(value: string): string {
  return /['\r\n]/.test(value) ? JSON.stringify(value) : `'${value}'`;
}

function tomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

/** Codex 认的 TOML：config.toml 里一节 [mcp_servers.gemini]。 */
export function tomlConfig(launch: ConnectorLaunch): string {
  const lines = [
    `[mcp_servers.${SERVER_NAME}]`,
    `command = ${tomlString(launch.command)}`,
    `args = [${launch.args.map(tomlString).join(', ')}]`,
  ];
  const env = Object.entries(launch.env);
  if (env.length > 0) {
    const pairs = env.map(([key, value]) => `${tomlKey(key)} = ${tomlString(value)}`);
    lines.push(`env = { ${pairs.join(', ')} }`);
  }
  return lines.join('\n');
}

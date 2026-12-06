export const FENG_CLI: string;
export const MCP_SERVERS_ENV: 'FENG_MCP_SERVERS';
export const READ_ONLY_TOOLS: readonly string[];
export const MODES: readonly { readonly id: string; readonly name: string }[];

export function readUserMcpDir(dir: unknown): import('@feng/contracts').UserMcpEntry[];
export function fengSessionIdOf(id: string): string;

/** 从派活交来的 MCP 配置里挑出角色环境变量，原样交给风命令行。 */
export function taskRoleEnvOf(mcpServers: unknown): Record<string, string>;

export function promptText(blocks: unknown): string;
export function configOptions(session: { readonly mode: string }): Record<string, unknown>[];

export function runFengAcpAgent(io?: {
  readonly stdin?: NodeJS.ReadableStream;
  readonly stdout?: NodeJS.WritableStream;
  readonly env?: Record<string, string | undefined>;
  /** 只给测试换成假的风。 */
  readonly cliPath?: string;
}): Promise<{ done: Promise<void> }>;

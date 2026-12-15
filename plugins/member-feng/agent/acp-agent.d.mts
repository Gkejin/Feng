export const FENG_CLI: string;
export const MCP_SERVERS_ENV: 'FENG_MCP_SERVERS';
export const READ_ONLY_TOOLS: readonly string[];
export const MODES: readonly { readonly id: string; readonly name: string }[];

/** 风的命令行入口：打包版按 FENG_BUNDLE_ROOT（或兼容的 FENG_PLUGINS_ROOT）找 cli.mjs，开发版为源码 cli.ts。 */
export function resolveFengCli(env?: Record<string, string | undefined>): string;

export function readUserMcpDir(dir: unknown): import('@feng/contracts').UserMcpEntry[];
export function fengSessionIdOf(id: string): string;

/** 从派活交来的 MCP 配置里挑出角色环境变量，原样交给风命令行。 */
export function taskRoleEnvOf(mcpServers: unknown): Record<string, string>;

export function promptText(blocks: unknown): string;
export function configOptions(session: {
  readonly mode: string;
  readonly model?: string;
}): Record<string, unknown>[];

/** 非 Windows 给成员进程开新进程组；Windows 的选项原样返回。 */
export function agentSpawnOptions(
  platform: string,
  options?: Record<string, unknown>,
): Record<string, unknown>;

/** 平台、pid 和注入的 kill/spawnSync 决定怎么结束成员进程，便于不真起进程地单测。 */
export function terminateProcessTree(
  platform: string,
  pid: number | undefined,
  options?: {
    readonly signal?: string;
    readonly kill?: (pid: number, signal: string) => void;
    readonly spawnSync?: (
      command: string,
      args: readonly string[],
      options: Record<string, unknown>,
    ) => unknown;
  },
): {
  readonly command: 'none' | 'taskkill' | 'signal';
  readonly pid?: number;
  readonly target?: number;
  readonly signal?: string;
  readonly fallback?: string;
  readonly error?: unknown;
};

export function runFengAcpAgent(io?: {
  readonly stdin?: NodeJS.ReadableStream;
  readonly stdout?: NodeJS.WritableStream;
  readonly env?: Record<string, string | undefined>;
  /** 只给测试换成假的风。 */
  readonly cliPath?: string;
}): Promise<{ done: Promise<void> }>;

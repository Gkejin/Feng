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

export function runClaudeAcpAgent(io?: {
  readonly stdin?: NodeJS.ReadableStream;
  readonly stdout?: NodeJS.WritableStream;
  readonly env?: Record<string, string | undefined>;
}): Promise<{ done: Promise<void> }>;

/** 续接旧会话失败、自动开新会话时，代理向调用方发的提醒。 */
export interface ClaudeResumeAttentionNotification {
  readonly sessionId: string;
  readonly reason: 'context_reset';
  readonly title: string;
  readonly body: string;
  readonly taskComplete: false;
}

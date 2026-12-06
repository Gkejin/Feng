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

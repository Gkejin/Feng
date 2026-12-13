export interface ExecCapability {
  run(
    command: string,
    args: readonly string[],
    options?: { readonly cwd?: string; readonly timeoutMs?: number; readonly signal?: AbortSignal },
  ): Promise<{
    code: number | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
  }>;
}
export function usageSessionId(record: {
  readonly sessionId?: unknown;
  readonly conversationId?: unknown;
}): string;
export function publishInputOf(record: {
  readonly input?: unknown;
  readonly requesterConversationId?: unknown;
}): Record<string, unknown>;
export default function apply(
  ctx: unknown,
  resources?: { exec?: ExecCapability | null; timer?: unknown } & Record<string, unknown>,
): Promise<unknown> | unknown;

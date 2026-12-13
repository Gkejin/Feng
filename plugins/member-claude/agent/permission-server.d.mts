export interface PermissionStep {
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly toolUseId: string;
}

export type PermissionDecision =
  | { readonly behavior: 'allow'; readonly updatedInput: Record<string, unknown> }
  | { readonly behavior: 'deny'; readonly message: string };

export function startPermissionServer(
  ask: (sessionId: string, step: PermissionStep) => Promise<PermissionDecision>,
): Promise<{ urlFor(sessionId: string): string; close(): Promise<void> }>;

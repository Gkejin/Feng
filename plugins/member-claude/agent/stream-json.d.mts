export const PERMISSION_SERVER: string;
export const PERMISSION_TOOL: string;
export const PERMISSION_TOOL_NAME: string;
export const PERMISSION_TIMEOUT_MS: number;
export const MODES: readonly { readonly id: string; readonly name: string }[];
export const DEFAULT_MODE: string;
export const MODEL_CHOICES: readonly { readonly value: string; readonly name: string }[];
export const EFFORT_CHOICES: readonly { readonly value: string; readonly name: string }[];

export interface CliArgsOptions {
  readonly sessionId?: string;
  /** true 用 --resume 接着这段对话；否则用 --session-id 开一段新的。 */
  readonly resume?: boolean;
  readonly mode?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly mcpConfig?: string;
  readonly disallowedTools?: readonly string[];
}

export function buildCliArgs(options?: CliArgsOptions): string[];
export function buildMcpConfig(servers: unknown, permissionUrl: string): string;
export function userMessageLine(prompt: unknown, sessionId: string): string;
export function toolKind(name: unknown): string;
export function toolTitle(name: unknown, rawInput: unknown): string;
export function toolLocations(rawInput: unknown): { path: string }[];
export function autoAllowEdit(mode: string, name: unknown, rawInput: unknown, cwd: string): boolean;
export function errorText(kind: unknown): string;

export interface TurnState {
  used: number | null;
  error: string;
  initSessionId: string;
}
export function createTurnState(): TurnState;

export interface TranslatedEvent {
  readonly updates: Record<string, unknown>[];
  readonly usage?: { used: number | null; size: number | null; costUsd: number | null };
  readonly done?: { stopReason?: string; error?: string };
}
export function translateEvent(event: unknown, turn: TurnState): TranslatedEvent;
export function configOptions(session: {
  readonly mode: string;
  readonly model: string;
  readonly effort: string;
}): Record<string, unknown>[];

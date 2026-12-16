import type { MemberThinkingSpec } from '@feng/contracts';
export interface LaunchOptions {
  readonly sessionId?: string;
  readonly model?: string;
  readonly overrideModel?: string;
  readonly effort?: string;
  readonly sandbox?: string;
  readonly askForApproval?: string;
  /** M11：把拼好的记忆文本经 -c developer_instructions=... 传入。 */
  readonly developerInstructions?: string;
}

export interface ExecutorResult {
  readonly stdout: string;
  readonly stderr?: string;
  readonly exitCode: number;
}

export type CommandExecutor = (argv: readonly string[]) => Promise<ExecutorResult>;

export interface AuthStatus {
  readonly loggedIn: boolean;
  readonly mode: string | null;
  readonly raw: string;
}

export interface QuotaView {
  readonly found: boolean;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
}

export const MEMBER_ID: string;
/** 思考档：经 -c model_reasoning_effort 下发，取值 minimal 到 xhigh；关不掉思考。 */
export const THINKING: MemberThinkingSpec;
export function buildLaunchArgs(options?: LaunchOptions): string[];
export function buildLaunchEnv(): Record<string, string>;
export function buildAuthStatusArgs(): string[];
export function parseAuthStatus(stdout: string, exitCode?: number): AuthStatus;
export function checkAuth(executor: CommandExecutor): Promise<AuthStatus>;
export function parseQuota(events?: readonly Record<string, unknown>[]): QuotaView;
export function checkQuota(
  executor: CommandExecutor,
  events?: readonly Record<string, unknown>[],
): Promise<{ auth: AuthStatus; quota: QuotaView }>;

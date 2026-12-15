import type { MemberThinkingSpec } from '@feng/contracts';
export interface MemberLaunchOptions {
  readonly claudeExecutable?: string;
  readonly which?: (command: string) => string | null | undefined;
}

export interface MemberLaunchConfig {
  readonly command: string;
  readonly args: string[];
  readonly env: Record<string, string>;
}

export interface ClaudeSessionMeta {
  readonly claudeCode: {
    readonly disallowedTools?: readonly string[];
  };
}

export interface ExecutorResult {
  readonly stdout: string;
  readonly stderr?: string;
  readonly exitCode: number;
}

export type CommandExecutor = (argv: readonly string[]) => Promise<ExecutorResult>;

export interface AuthStatus {
  readonly loggedIn: boolean;
  readonly configDirectory: string | null;
  readonly latestExpectedEndDate: string | null;
  readonly raw: Record<string, unknown> | null;
}

export interface QuotaView {
  readonly used: number;
  readonly size: number;
  readonly cost: number | null;
  readonly exhausted: boolean;
  readonly resetsAt: string | null;
}

export const MEMBER_ID: string;
/** 思考档：经 ACP 会话配置 effort 下发，取值是官方 claude --effort 认的几档；关不掉思考。 */
export const THINKING: MemberThinkingSpec;
/** 风自己的 ACP 端入口：驱动按 ACP 跟它说话，它拉起原样不改的官方 claude。 */
export const ACP_AGENT_ENTRY: string;
/** `where claude` 的输出里挑能直接起的：先 .exe，再 .cmd。 */
export function pickClaudeExecutable(whereOutput: string): string | undefined;
export function buildMemberLaunch(options?: MemberLaunchOptions): MemberLaunchConfig;
export interface SessionMetaOptions {
  readonly disallowedTools?: readonly string[];
  /** 同厂商子会话开关；不是 true 就禁掉 Task、Agent 两个开子会话的工具。 */
  readonly allowSubSessions?: boolean;
}

export function buildSessionMeta(options?: SessionMetaOptions): ClaudeSessionMeta;
export function buildAuthStatusArgs(): string[];
export function parseAuthStatus(stdout: string, exitCode?: number): AuthStatus;
export function checkAuth(executor: CommandExecutor): Promise<AuthStatus>;
export function parseQuota(
  authStatus: AuthStatus | Record<string, unknown> | null,
  usageEvents?: readonly Record<string, unknown>[],
): QuotaView;
export function checkQuota(
  executor: CommandExecutor,
  usageEvents?: readonly Record<string, unknown>[],
): Promise<QuotaView>;

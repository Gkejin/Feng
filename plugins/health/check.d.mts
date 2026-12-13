/**
 * 体检插件检查逻辑的类型声明。运行时实现见 check.mjs。
 */

export type HealthStatus = '正常' | '有问题' | '查不了';
export type HealthLevel = 'required' | 'suggested' | 'optional';
export type HealthItemName = 'installed' | 'version' | 'login' | 'quota';

export interface ExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly timedOut: boolean;
}

export interface ExecOptions {
  readonly timeoutMs: number;
}

export type CommandExecutor = (
  argv: readonly string[],
  options: ExecOptions,
) => Promise<ExecResult>;

export interface EnvironmentView {
  readonly PATH: string;
  readonly PATHEXT: string;
  readonly [name: string]: string;
}

export interface MarvisLookup {
  readonly found: boolean;
  readonly where: string | null;
  readonly how: 'process' | 'path' | null;
}

export interface HealthMemberInput {
  readonly id: string;
  readonly label: string;
}

export interface DataDirProbeResult {
  readonly ok: boolean;
  /** 原始结果，只进原始输出。 */
  readonly detail: string;
  /** 给用户可见句子的后果话术。 */
  readonly summary?: string;
  /** 探针本身不可用，不代表数据目录坏了。 */
  readonly unavailable?: boolean;
  readonly path?: string;
}

export interface AppProbeResult {
  readonly ok: boolean;
  /** 给用户可见句子的后果话术。 */
  readonly summary?: string;
  /** 探针的原始说明，summary 没给时用它。 */
  readonly detail?: string;
  /** 探针本身不可用，不代表应用本体坏了。 */
  readonly unavailable?: boolean;
}

export interface ButlerModelProbeResult {
  readonly ok: boolean;
  /** 连上的是哪一个：本机 Magpie 的地址，或自建的模型服务。 */
  readonly where?: string;
  /** 连不上的原因，给用户看的一句话。 */
  readonly reason?: string;
  /** 探针的原始说明，reason 没给时用它。 */
  readonly detail?: string;
  /** 探针本身不可用（拿不到服务、管家没选用服务），不代表连不上。 */
  readonly unavailable?: boolean;
}

export interface HealthDependency {
  readonly members: readonly HealthMemberInput[];
  readonly executor: CommandExecutor;
  readonly readEnvironment: () => EnvironmentView | Promise<EnvironmentView>;
  readonly isFile: (path: string) => boolean | Promise<boolean>;
  readonly findMarvis: () => MarvisLookup | Promise<MarvisLookup>;
  readonly now?: () => number;
  /** 数据目录读写探针；不注入时那一行明确报「没法查」。 */
  readonly probeDataDir?: () => DataDirProbeResult | Promise<DataDirProbeResult>;
  /** 应用本体界面连通探针；不注入时那一行写「这次没查」。 */
  readonly probeApp?: () => AppProbeResult | Promise<AppProbeResult>;
  /** 管家模型连通探针（Magpie 地址或自建的模型服务）；不注入时那一行明确报「这次没查」。 */
  readonly probeButlerModel?: () => ButlerModelProbeResult | Promise<ButlerModelProbeResult>;

  /** 每查完一行回调一次：done 为已查行数，total 为本次总行数。 */
  readonly onRow?: (row: HealthRow, done: number, total: number) => void;
}

export interface HealthItem {
  readonly name: HealthItemName;
  readonly status: HealthStatus;
  readonly detail: string;
  readonly fix: string | null;
  readonly executablePath: string | null;
  readonly version: string | null;
  /** 命令到点没返回。 */
  readonly timedOut: boolean;
}

export interface HealthRow {
  readonly id: string;
  readonly label: string;
  readonly level: HealthLevel;
  readonly status: HealthStatus;
  readonly line: string;
  readonly fix: string | null;
  readonly checks: readonly HealthItem[];
}

export interface HealthSkippedMember {
  readonly id: string;
  readonly label: string;
  readonly reason: string;
}

export interface HealthReport {
  readonly checkedAt: number;
  /** 本次报告落盘的文件名（在插件数据目录里）；没写成时为 null。 */
  readonly reportFile?: string | null;
  /** 本次体检用时（毫秒）。 */
  readonly durationMs: number;
  readonly rows: readonly HealthRow[];
  readonly skipped: readonly HealthSkippedMember[];
}

export interface FindExecutableInput {
  readonly command: string;
  readonly env: EnvironmentView;
  readonly isFile: (path: string) => boolean | Promise<boolean>;
}

export const HEALTH_SERVICE_NAME: string;
export const HEALTH_COMMAND_EVENT: string;
export const HEALTH_REPORT_EVENT: string;
export const HEALTH_PROGRESS_EVENT: string;
export const RUN_HEALTH_CHECK_OP: string;
export const LEVEL_REQUIRED: 'required';
export const LEVEL_SUGGESTED: 'suggested';
export const LEVEL_OPTIONAL: 'optional';
export const VERSION_TIMEOUT_MS: number;
/** 成员体检表里全部成员的命令，去重后按表里的先后排列；要「这次要查的成员」的命令用 memberCommandsOf。 */
export const MEMBER_COMMANDS: readonly string[];
/** 取一批成员在体检表里的查询命令，去重后按传入先后排列；体检表没收录的成员跳过。 */
export function memberCommandsOf(members: readonly { readonly id: string }[]): string[];
export const STATUS_OK: '正常';
export const STATUS_PROBLEM: '有问题';
export const STATUS_UNKNOWN: '查不了';

export function findExecutable(input: FindExecutableInput): Promise<string | null>;
export function parseRegQueryInstallPath(stdout: string): string | null;
export function dataDirFailureSummary(error: unknown): string;
export function runHealthCheck(dependencies: HealthDependency): Promise<HealthReport>;

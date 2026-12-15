import type { AcpTrafficFrame, AcpTrafficReadOptions, AcpTrafficRecorder } from './traffic.mjs';

export interface AcpDriverJobStdout {
  setEncoding?(encoding: string): void;
  on?(event: string, listener: (chunk: unknown) => void): void;
  once?(event: string, listener: () => void): void;
}

export interface AcpDriverJob {
  stdin: { write(text: string): unknown } | null;
  stdout: AcpDriverJobStdout | null;
  /** 成员起不来时报错靠它：宿主句柄不一定给，所以是可选的。 */
  stderr?: AcpDriverJobStdout | null;
  /** 句柄就是子进程本身时才有 exit 事件和 exitCode。 */
  on?(event: string, listener: (code: unknown) => void): void;
  exitCode?: number | null;
  dispose(): Promise<void> | void;
  killParent(): void;
}

export interface AcpDriverResources {
  job: {
    spawn(
      command: string,
      args: readonly string[],
      options: { cwd: string; env: Record<string, string | undefined> },
    ): Promise<AcpDriverJob>;
  };
  provide?(name: string, value: unknown): { dispose(): void } | undefined;
}

export interface AcpDriverFsScope {
  readonly allow?: readonly string[];
}

export interface AcpDriverScopedFs {
  list(path: string): Promise<string[]>;
  /** 建会话目录用；基座给的受限接口都有，测试里的假接口可以只给 list。 */
  mkdir?(path: string, options?: { readonly recursive?: boolean }): Promise<void>;
  /** 删会话目录用；force 让「本来就不在」不算错。 */
  remove?(
    path: string,
    options?: { readonly recursive?: boolean; readonly force?: boolean },
  ): Promise<void>;
}

export interface AcpDriverContext {
  emit(event: string, payload: Record<string, unknown>): void;
  on(event: string, listener: (payload: unknown) => void): { dispose(): void };
  fs?: (scope?: AcpDriverFsScope) => AcpDriverScopedFs;
}

/** 成员提醒帧（member/attention）：正常说完那一帧带本轮成员最后一句，派活从 lastReply 认额度用完。 */
export interface AcpMemberAttention {
  readonly memberId: string;
  readonly sessionId: string;
  readonly conversationId?: string;
  readonly round: number;
  readonly reason: string;
  readonly title: string;
  readonly body: string;
  readonly taskComplete: boolean;
  /** 这一轮成员最后一条 kind=message 的正文（流式片段拼成整条）；只有 completed 帧、且本轮说过话时才带。 */
  readonly lastReply?: string;
}

export interface AcpDriverLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

export interface AcpDriverLaunchResolution {
  readonly launch: AcpDriverLaunch | null;
  readonly configOverrides?: Readonly<Record<string, string>>;
  /** 单次覆盖（模型、思考档）没生效：launch 是成员默认配置，message 写明原因。 */
  readonly unsupported?: boolean;
  /** 成员不认的单次覆盖项，比如只认模型的成员收到 effort。 */
  readonly ignored?: readonly string[];
  readonly message?: string;
}

export interface AcpDriverMemberDefinition {
  readonly sessionMeta?: () => unknown;
  /** 成员显示名，审批卡和提醒里用；没有就用成员编号。 */
  readonly label?: string;
}

export interface CreateAcpDriverOptions {
  readonly cwd?: string;
  /** 数据文件夹：没显式给工作目录的会话落在它下面的「会话/<会话编号>」。 */
  readonly dataDir?: string;
  readonly agentCommand?: string;
  readonly agentArgs?: readonly string[];
  /** 会话建好后要覆盖的 config option 值，按 configId 逐项下发 session/set_config_option。 */
  readonly configOverrides?: Readonly<Record<string, string>>;
  readonly resolveLaunch?: (
    memberId: string,
    overrides: Record<string, unknown>,
  ) => AcpDriverLaunch | AcpDriverLaunchResolution | null;
  readonly resolveMember?: (memberId: string) => AcpDriverMemberDefinition | null | undefined;
  readonly traffic?: AcpTrafficRecorder;
  readonly trafficLimit?: number;
  readonly onTrafficFrame?: (frame: AcpTrafficFrame) => void;
  /** 一轮里成员静默多久发一次非破坏性预警：默认 30 分钟，传小值便于用假时钟验证。 */
  readonly idleTimeoutMs?: number;
  /**
   * 建会话（session/new）的时限，默认 60 秒；也可用环境变量 ACP_SESSION_NEW_TIMEOUT_MS 调。
   * initialize 和其他 ACP 调用仍走 10 秒；起不来时不复用原会话号，下次派活必须重新起。
   */
  readonly sessionNewTimeoutMs?: number;
  /** 问答卡没人答多少秒静默跳过：每张卡现读，0 或不给就一直等（设置「问答卡静默跳过」）。 */
  readonly questionSkipSeconds?: () => unknown;
}

export interface AcpDriver {
  apply(commandEvent?: string, intercept?: (payload: Record<string, unknown>) => boolean): void;
  dispose(): Promise<void>;
  handle(commandPayload: Record<string, unknown>): Promise<void>;
  listTraffic(sessionId: string, options?: AcpTrafficReadOptions): readonly AcpTrafficFrame[];
  clearTraffic(sessionId?: string): void;
}

export declare function createAcpDriver(
  ctx: AcpDriverContext,
  resources: AcpDriverResources,
  options?: CreateAcpDriverOptions,
): AcpDriver;

export declare function defaultAgentArgs(): readonly string[];

/** 派活起的会话号（m9-mcp-…、center-…）：只是派活编号，不是成员的旧会话，起会话不走续接。 */
export declare function isDispatchNewSessionId(sessionId: unknown): boolean;

/** 没指定工作目录的会话站在哪：数据文件夹，拿不到就是系统临时目录，绝不回落到 process.cwd()。 */
export declare function defaultSessionCwd(dataDir?: unknown): string;

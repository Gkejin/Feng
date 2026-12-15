import type { MemberThinkingSpec } from '@feng/contracts';

export interface MemberLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

export interface MemberDefinition {
  readonly label?: string;
  /** 只给测试和端到端用的成员（M5 假成员）：正式用时报出去的名单里没有它。 */
  readonly testOnly?: boolean;
  /** 出方案稿时切到的模式编号（ACP 配置项 mode 的值）：只出方案、不改文件。 */
  readonly draftMode?: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly overrideCommand?: string;
  readonly overrideKeys?: readonly string[];
  readonly overrideVia?: 'acp';
  /**
   * 思考档怎么设：写配置项名和认的档，注册表把派活给的八档（effort）换成它；
   * 'native' 是成员自己从启动环境读八档（风）；不写就是没有思考档可选。
   */
  readonly thinking?: MemberThinkingSpec | 'native';
  /** 开会话时经 ACP 会话配置下发的默认值；本次点名的同名项盖过它。 */
  readonly configDefaults?: Readonly<Record<string, string>>;
  readonly launch?: () => MemberLaunch | null;
  readonly sessionMeta?: () => unknown;
  readonly buildLaunchArgs?: (options?: Record<string, unknown>) => readonly string[];
  readonly buildAuthStatusArgs?: () => readonly string[];
  readonly parseAuthStatus?: (stdout: string, exitCode?: number) => unknown;
  readonly checkAuth?: (
    executor: (argv: readonly string[]) => Promise<unknown>,
  ) => Promise<unknown>;
  readonly parseQuota?: (...args: readonly unknown[]) => unknown;
  readonly checkQuota?: (...args: readonly unknown[]) => Promise<unknown>;
}

export interface LaunchOverrideResult {
  readonly launch: MemberLaunch | null;
  readonly unsupported: boolean;
  readonly ignored: string[];
  readonly message: string;
  readonly configOverrides?: Readonly<Record<string, string>>;
}

export interface RegisteredMember {
  readonly id: string;
  readonly label: string;
}

export interface Registry {
  /** 交回只撤这一次登记的函数：名单里还是这一份才删，撤成了返回 true。 */
  register(id: string, definition: MemberDefinition): () => boolean;
  /** 按编号撤下自定义成员；内置成员一律不撤，返回 false。 */
  unregister(id: string): boolean;
  /** 成员插件关掉时调：撤出名单、定义先停着，返回这次真撤下的编号。 */
  withdraw(ids: string | readonly string[]): string[];
  /** 成员插件再开时调：放回 withdraw 停着的定义，返回这次放回的编号。 */
  reinstate(ids: string | readonly string[]): string[];
  /** 名单每变一次调一次 listener；返回的函数取消订阅。 */
  onChange(listener: () => void): () => void;
  get(id: string): (MemberDefinition & { readonly id: string }) | null;
  has(id: string): boolean;
  list(): RegisteredMember[];
  resolveLaunch(id: string): MemberLaunch | null;
  /** 带单次覆盖时返回完整结果（含 unsupported、message），不再只给 launch。 */
  resolveLaunch(id: string, overrides: Record<string, unknown>): LaunchOverrideResult;
  resolveLaunchWithOverrides(id: string, overrides?: Record<string, unknown>): LaunchOverrideResult;
}

/** 内置成员编号：外部经消息登记、撤销都不许动它们。 */
export const BUILTIN_MEMBER_IDS: readonly string[];
export function isBuiltinMemberId(id: unknown): boolean;
export function fakeMemberLaunch(): MemberLaunch;
/** 插件入口经基座受控接口查到本机 claude 路径后注入；空值按未注入处理。 */
export function configureClaudeExecutable(value: unknown): void;
/** `where claude` 的原样输出交进来，挑能直接起的那个（先 .exe 再 .cmd）。 */
export function configureClaudeFromWhere(stdout: string): void;
export function createRegistry(): Registry;
export function defaultRegistry(): Registry;
export const sharedRegistry: Registry;

import type { MarvisDriver } from './fake-driver.mjs';
import type { MarvisScopedFs } from './sessions.mjs';
export declare const MARVIS_MEMBER_ID: 'marvis';
export declare const MARVIS_CONFIRM_APPROVAL_TYPE: 'marvis_confirm';
export declare const MARVIS_AUTO_CONFIRM_SETTING: 'autoConfirm.marvis';
export declare const MARVIS_DRIVER_OPERATIONS: readonly string[];
/** 本人直接在 Marvis 里点掉卡后，撤回风侧审批卡时写的原因。 */
export declare const MARVIS_HANDLED_IN_APP_REASON: string;
export interface MarvisService {
  /**
   * 会话对象：status、conversationId、round；等回答期间带 prompting: true，
   * 自动确认查看循环看到这个记号就跳过，收口归 prompt()。
   */
  readonly sessions: Map<string, Record<string, unknown>>;
  readonly approvals: Map<string, Record<string, unknown>>;
  /** runAutoConfirm 点成功、还在待确认列表里的卡键（会话|卡片键）；卡从列表消失即清。 */
  readonly autoClickedCards: ReadonlySet<string>;
  /** 按群会话号或 Marvis 对话号删对话；逐条回 { id, ok, error }。 */
  deleteSessions(
    items: ReadonlyArray<unknown>,
  ): Promise<ReadonlyArray<{ id: string; ok: boolean; error: string }>>;
  /** 群会话被彻底删掉时清掉它记下的对话号。 */
  forgetGroupSession(
    sessionId: string,
  ): Promise<ReadonlyArray<{ id: string; ok: boolean; error: string }>>;
  readonly sessionStore: {
    idsFor(sessionId: string): Promise<string[]>;
    all(): Promise<Record<string, string[]>>;
  };
  readonly dataDir: string;
  handleAcpCommand(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  handleApprovalDecision(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  ensureConnected(): Promise<Record<string, unknown>>;
  /** 卡片转审批卡入队；同一编号已在队里就不再发 enqueue，返回已有的那张。 */
  enqueueCards(
    session: Record<string, unknown>,
    cards: ReadonlyArray<Record<string, unknown>>,
  ): Promise<ReadonlyArray<Record<string, unknown>>>;
  runAutoConfirm(): Promise<void>;
  /** 看一眼你自己在 Marvis 里开的对话，有等确认的卡就点掉；测试直接调。 */
  watchOnce(): Promise<void>;
  /** 用风打开 Marvis，结果同时发成一条通知。 */
  openMarvis(): Promise<{ kind: 'marvis_opened' | 'marvis_problem'; message: string }>;
  autoConfirmEnabled(): boolean;
  /** 自动确认现在开着没有：有派给 Marvis 的活在跑才为 true，最后一件结束即 false。 */
  autoConfirmActive(): boolean;
  dispose(): Promise<void>;
  limit(): number;
  label(memberId: string): string;
}
export interface MarvisServiceOptions {
  driver: MarvisDriver;
  emit?: (event: string, payload: Record<string, unknown>) => void;
  settings?: unknown;
  sleep?: (ms: number) => unknown | Promise<unknown>;
  /** 注入时钟：判断没看到在跑的会话是否等够 60 秒；不给就用 Date.now。 */
  now?: () => number;
  pollMs?: number;
  pollAttempts?: number;
  autoConfirmMs?: number;
  maxAutoRetries?: number;
  maxConnectRetries?: number;
  /** 多久看一次你自己开的 Marvis 对话；只在有派给 Marvis 的活在跑时才看，0 或不给就不看。 */
  watchMs?: number;
  /** 插件数据目录：对话号落这里，重启后还在；不给就按 FENG_DATA_DIR 找。 */
  dataDir?: string;
  /** 宿主上下文：给 on 就订阅 groups/session-deleted，插件关掉时退订；给 fs 就用它读写插件数据目录。 */
  ctx?: {
    on?(event: string, handler: (payload: unknown) => unknown): unknown;
    fs?(scope?: { allow?: readonly string[]; readonlyAllow?: readonly string[] }): MarvisScopedFs;
  };
  /** 插件资源：给 provide 就登记 member-marvis:service。 */
  resources?: { provide?(name: string, value: unknown): unknown; dataDir?: string };
  /** 直接给登记函数；优先于 resources.provide。 */
  provide?(name: string, value: unknown): unknown;
}
export declare function createMarvisService(options: MarvisServiceOptions): MarvisService;
export declare function marvisMemberDefinition(): Record<string, unknown>;
/** 登记进成员注册表，交回只撤这一次登记的函数（插件关掉时调）。 */
export declare function registerMarvisMember(registry: any): () => boolean;
export declare function buildApprovalCard(input: Record<string, unknown>): Record<string, unknown>;

export interface MarvisDriver {
  connect(options?: { onWaiting?: (notice: { message: string }) => void }): Promise<unknown>;
  createConversation(text: string): Promise<{ sessionId?: string }>;
  listConversations(): Promise<ReadonlyArray<Record<string, unknown>>>;
  getReply(sessionId: string): Promise<string>;
  /** 本轮 Marvis 说过的全部正文，按顺序；驱动不给就只当最后一条。 */
  listReplyBodies?(sessionId: string): Promise<readonly string[]>;
  stop(sessionId: string): Promise<unknown>;
  listPendingCards(
    sessionId: string,
    options?: { keepActive?: boolean },
  ): Promise<ReadonlyArray<Record<string, unknown>>>;
  /** 卡上两个及以上方案时不替你选：以 code: 'needs_human_options' 拒掉，options 带选项原文。 */
  clickCard(sessionId: string, cardId: string, choice: 'confirm' | 'cancel'): Promise<unknown>;
  dispose?(): unknown | Promise<unknown>;
  /** Marvis 带调试端口开着就返回侧栏状态，没开就返回 null；不拉起 Marvis。 */
  peek?(): Promise<{
    activeId: string;
    focused: boolean;
    rows: ReadonlyArray<Record<string, unknown>>;
  } | null>;
  /** 在 Marvis 窗口顶上显示或去掉「风在帮你自动确认」的小标。 */
  showBadge?(on: boolean): Promise<unknown>;
  /** 带调试端口打开 Marvis 窗口；already 已是风打开的，user-opened 是你直接打开的，opened 刚打开。 */
  openWindow?(): Promise<{ action: 'already' | 'user-opened' | 'opened' }>;
  /** 切回某个对话。 */
  showConversation?(sessionId: string): Promise<unknown>;
  /** 删一个 Marvis 对话；驱动不支持时调用方逐条报错，不静默丢记录。 */
  deleteConversation?(sessionId: string): Promise<unknown>;
}
export interface FakeMarvisDriver extends MarvisDriver {
  readonly clicks: Array<{ sessionId: string; cardId: string; choice: 'confirm' | 'cancel' }>;
  readonly actions: Array<Record<string, unknown>>;
  /** 每次查卡记下会话编号和有没有要求保留本人当前会话。 */
  readonly reads: Array<{ sessionId: string; keepActive: boolean }>;
  /** 真正切过去的会话（showConversation 调用）。 */
  readonly shown: string[];
  /** 点完卡后还原回本人原来那个会话。 */
  readonly restores: string[];
  /** 假 Marvis 里的对话表，测试可改状态模拟正在跑。 */
  readonly conversations: Map<string, { status?: string }>;
  /** 真正删掉的 Marvis 对话号，按顺序；测试据此看删到没删到。 */
  readonly deleted: string[];
  deleteConversation(sessionId: string): Promise<{ ok: boolean; conversationId: string }>;
  /** 本人正看着的会话；测试可写它来模拟本人中途切走。 */
  activeId: string;
  peek(): Promise<{
    activeId: string;
    focused: boolean;
    rows: ReadonlyArray<Record<string, unknown>>;
  } | null>;
  showBadge(on: boolean): Promise<unknown>;
  showConversation(sessionId: string): Promise<unknown>;
}
export declare function createFakeMarvisDriver(options?: Record<string, unknown>): FakeMarvisDriver;

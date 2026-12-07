/** 空交回怎么处理：回复空且没改动时，放回重派一次、同版本第二次记卡住；判不准的照旧交回。 */
export function emptyReturnDecision(
  reply: unknown,
  changedFiles: unknown,
  retriedVersion: unknown,
  taskVersion: unknown,
): { action: string; reason?: string; version?: number };
export function classifyFailure(title: unknown, body: unknown): string;
export function stuckReasonOf(reply: unknown): string;
export function executorPrompt(card: string, continued?: boolean): string;
export function returnPrompt(reason: string, card?: string): string;
export function draftPrompt(card: string): string;
export function integratePrompt(
  card: string,
  drafts: readonly { readonly label: string; readonly ok: boolean; readonly text: string }[],
): string;
export function createCenterDispatcher(deps: Record<string, unknown>): {
  tick(): Promise<void>;
  onUpdate(payload: Record<string, unknown>): void;
  onAlive(sessionId: string): void;
  onAttention(payload: Record<string, unknown>): Promise<void>;
  onCenterChanged(): Promise<void>;
  sessions: Map<string, Record<string, unknown>>;
  /** 出稿会话：会话编号 → 哪件任务、哪家、攒着的回复。 */
  drafts: Map<string, Record<string, unknown>>;
  /**
   * 没派成的件和原因（新的在前，最多 50 条）。
   * 额度挡下的跳过记录由 center-wiring 补上 code、detail、quotaResetAt。
   */
  skipped(): {
    taskId: string;
    reason: string;
    at: number;
    /** 撞车跳过时：占着写范围的那件（任务编号，和派满风 logSkipped 的 collideTask 一套叫法）。 */
    collideTask?: string;
    /** 撞车跳过时：和它撞上的那个文件（派满风 logSkipped 的 collidePath）。 */
    collidePath?: string;
    /** 额度挡下时：原名额闸门原因（slot_full、memory_low、no_member、pinned_missing）。 */
    code?: string;
    /** 额度挡下时：给人看的额度提示。 */
    detail?: string;
    /** 额度挡下时：额度重置时刻（毫秒时间戳）。 */
    quotaResetAt?: number;
  }[];
};

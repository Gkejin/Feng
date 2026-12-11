/** 会话不在了放回队里时也往中心事件和基座日志写明原因，不留无声的放回。 */
/** 独占件回到队里到现在的等待毫秒数：按 updatedAt 算，没写退回 createdAt；时间不可信返回 0。 */
export function waitMsSinceQueued(task: unknown, now: number): number;
/** 这件活会不会和独占件抢：只读件、副本/副本写件、不在 Feng 仓库里的件都不抢。 */
export function isSafeTask(task: unknown): boolean;
/** 这一轮要不要为独占件停派轻活，纯函数（改 drain 进度）：连停满 15 分钟就歇 30 分钟照常派，歇完再停。 */
export function drainDecision(
  drain: { id: string | null; since: number; restUntil: number },
  exclId: string | null,
  wantDrain: boolean,
  now: number,
): { due: boolean; rest: boolean };
/** 空交回怎么处理：回复空且没改动时，放回重派一次、同版本第二次记卡住；判不准的照旧交回。 */
export function emptyReturnDecision(
  reply: unknown,
  changedFiles: unknown,
  retriedVersion: unknown,
  taskVersion: unknown,
): { action: string; reason?: string; version?: number };
export function classifyFailure(title: unknown, body: unknown): string;
/**
 * 两份写范围里撞上的那条路径：取占着那件写的那条原文；测过账本那两份不算撞，跳过，
 * 和任务中心 scopesOverlap 一个规矩。一条都不撞返回空串。
 */
export function clashPathOf(own: unknown, other: unknown): string;
export function stuckReasonOf(reply: unknown): string;
export function executorPrompt(card: string, continued?: boolean): string;
/** 并回撞冲突退回原人的说明：写清在副本里怎么对齐，冲突文件逐个列出。 */
export function mergeConflictReturnReason(conflictFiles: unknown): string;
export function returnPrompt(reason: string, card?: string): string;
export function draftPrompt(card: string): string;
export function integratePrompt(
  card: string,
  drafts: readonly { readonly label: string; readonly ok: boolean; readonly text: string }[],
): string;
/**
 * 中心派活调度器。deps 里除原有能力外，队列见底用这两个：
 * - queueFreeSlots(): number：这一轮还剩多少个空位（各成员 freeSlotsOf 求和，接线处算）。
 * - notifyQueueLow(text): void：有空位却一件也派不出时叫醒派活方补卡，文案照派满风 lowWaterLine。
 * - takeFengPins(): boolean：设置里让内置派活接管点名风的件；每拍现读，没接线或读不到按关，
 *   开着时点名风的件照普通件算名额、写范围和重活，关着时记「交给派满风」跳过。
 *
 * 错开起会话：deps.staggerMs 是两次起会话之间至少隔的毫秒数，没传默认 20 秒（和派满风的
 * STAGGER_MS 一致）。刚起过一件、还没到间隔时，这一拍后面的件记「错开起会话」跳过、不进停摆计数，
 * 由一个单次定时器到点再跑一拍接着起，不阻塞事件循环。
 */
export function createCenterDispatcher(deps: Record<string, unknown>): {
  /**
   * 跑一拍派活。起会话跨 await 期间外部暂停、改卡、退回，或者刚起的件还没到错开间隔：
   * 这一轮就此收住，下一轮先查暂停、再用新取的那份视图重扫，不拿 await 前的旧快照接着派。
   */
  tick(): Promise<void>;
  /** 关停：清掉错开起会话挂的定时器，热卸载时不留占用。 */
  stop(): void;
  onUpdate(payload: Record<string, unknown>): void;
  onAlive(sessionId: string): void;
  onAttention(payload: Record<string, unknown>): Promise<void>;
  onCenterChanged(): Promise<void>;
  sessions: Map<string, Record<string, unknown>>;
  /** 上级明确下令 discardWorktree 时才把工作副本标脏；默认保留现场。 */
  markDirty(taskId: string): void;
  /** 出稿会话：会话编号 → 哪件任务、哪家、攒着的回复。 */
  drafts: Map<string, Record<string, unknown>>;
  /**
   * 没派成的件和原因（新的在前，最多 50 条）。
   * 额度挡下的跳过记录由 center-wiring 补上 code、detail、quotaResetAt。
   */
  /** 停摆：连着三轮有件没派出；派出一件就清掉。 */
  stall(): { since: number; reason: string } | null;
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

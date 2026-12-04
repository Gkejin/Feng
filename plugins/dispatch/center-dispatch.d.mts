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
  /** 没派成的件和原因（新的在前，最多 50 条）。 */
  skipped(): { taskId: string; reason: string; at: number }[];
};

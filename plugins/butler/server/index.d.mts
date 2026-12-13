export interface ButlerToolResult {
  content: readonly { type: string; text?: string }[];
  details?: unknown;
  structuredContent?: unknown;
  isError?: boolean;
}

export interface ButlerTool {
  name: string;
  label?: string;
  description?: string;
  execute: (toolCallId: string, params: unknown) => Promise<ButlerToolResult>;
}

export interface ButlerRuntimeState extends Record<string, unknown> {
  /** 等你在确认卡上批的那件改动；没有就是 null。 */
  pendingConfirmation: Record<string, unknown> | null;
  /** 管家群里的风调工具拿回的结果，按请求编号认领，最多留 20 条。 */
  toolResults: readonly Record<string, unknown>[];
}

export interface ButlerRuntime {
  state: ButlerRuntimeState;
  tools: readonly ButlerTool[];
  emitState: () => void;
  handleCommand: (payload: unknown) => Promise<void>;
  /** 审批插件发来的决定：只认管家自己放进去的确认卡，批了写入、不批作废，都在管家群里说一声。 */
  onDecision: (payload: unknown) => Promise<void>;
  dispose: () => void;
  hasActiveSecret: () => boolean;
  providerTypes: readonly string[];
  trafficRecords: readonly unknown[];
}

export function createButlerRuntime(
  ctx: Record<string, unknown>,
  resources?: Record<string, unknown>,
): ButlerRuntime;

export type ButlerApply = (
  ctx: Record<string, unknown>,
  resources?: Record<string, unknown>,
) => (() => void) | Promise<() => void>;

export const BUTLER_COMMAND_EVENT: string;
export const BUTLER_STATE_EVENT: string;

declare const apply: ButlerApply;
export default apply;

import type { DeliveryArtifact } from '@feng/contracts';

export function collectDelivery(deps: {
  readonly changedFiles: readonly string[];
  readonly addedFiles: readonly string[];
  readonly root: string;
  readonly base: string;
  readonly git: (args: string[]) => Promise<string>;
  readonly size: (path: string) => Promise<number>;
  readonly readText: (path: string) => Promise<string>;
  /** 成员最后一条助手回复：交回摘要从它抽。 */
  readonly reply?: string;
}): Promise<{
  readonly changedFiles: string[];
  readonly artifacts: DeliveryArtifact[];
  readonly diffs: Record<string, string>;
  /** 交回摘要：取最后一段行首「状态：」（代码块里不算）到段尾；没行首状态时取句中「状态：做完／没做完：原因」；都没有取最后一段前 500 字。超长裁中间并注明。 */
  readonly summary: string;
}>;

/** 从成员最后一条回复抽交回摘要：取最后一段状态（代码块里不算，句中状态也认），超长裁中间并注明；没有回复给空串。 */
export function statusSummaryOf(text?: string): string;
/** 交回写明没做成就回状态行，否则回空串。 */
export function notDoneLineOf(text?: string): string;
/** 交回里给人看的正文：去掉思考段、行首状态行和说法提醒段，代码块原样留。 */
export function handoffBodyOf(text?: string): string;

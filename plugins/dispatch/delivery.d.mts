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
  /** 交回摘要：「状态：」行连同其后最多 20 行；没有状态行取最后一段前 500 字。 */
  readonly summary: string;
}>;

/** 从成员最后一条回复抽交回摘要；没有回复给空串。 */
export function statusSummaryOf(text?: string): string;

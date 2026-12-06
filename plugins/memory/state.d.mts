export interface MemoryBlockInput {
  readonly id?: string;
  readonly content: string;
  readonly label?: string;
  readonly scope?: string;
  readonly groupId?: string;
  readonly memberId?: string;
  readonly version?: number | string;
}

export interface CompositionInput {
  readonly settings: Record<string, unknown>;
  readonly rulesText?: string;
  /** 规则读取时的问题（读不到／转码／截断）；非空时首条消息里写明原因。 */
  readonly rulesProblem?: string;
  readonly groupBlocks: readonly MemoryBlockInput[];
  readonly memberBlocks: readonly MemoryBlockInput[];
  readonly taskText: string;
}

export interface CapacityCheck {
  readonly ok: boolean;
  readonly exceededBytes: number;
  readonly exceededLines: number;
  readonly warn: boolean;
}

export function shareAcrossGroups(settings: unknown): boolean;
export function loadRules(settings: unknown): boolean;
export function memoryStorageGroupId(scope: string, groupId: string, settings: unknown): string;
export const CITATION_NOTE: string;

export interface CitationOpenOptions {
  readonly from?: number | null;
  readonly to?: number | null;
  readonly version?: number | string | null;
  readonly label?: string;
  readonly scope?: string;
  readonly groupId?: string;
  readonly memberId?: string;
}

export interface CitationOpenResult {
  readonly ok: boolean;
  readonly status: 'ok' | 'missing' | 'out-of-range' | 'version-conflict';
  readonly message: string;
  readonly blockId: string;
  readonly text: string;
  readonly title: string;
  readonly scope: string;
  readonly version: number | string | null;
  readonly closestBlockId: string | null;
  readonly expectedVersion: number | string | null;
  readonly currentVersion?: number | string;
  readonly from: number | null;
  readonly to: number | null;
}

export interface CitationService {
  resolve(blockId: string): Record<string, unknown> | null;
  openCitation(blockId: string, options?: CitationOpenOptions): CitationOpenResult;
}

export function createCitationService(memoryStore: unknown): CitationService;

export function composeFirstMessage(input: CompositionInput): string;
export function checkCapacity(text: string, limitBytes: number, limitLines: number): CapacityCheck;

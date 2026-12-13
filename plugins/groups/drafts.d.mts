import type { GroupState } from './state.d.mts';

export interface DraftAttachment {
  readonly name: string;
  readonly path: string;
  readonly size?: number;
}

/** 输入框里还没发的话：正文和附件。 */
export interface ComposerDraft {
  readonly text: string;
  readonly attachments: readonly DraftAttachment[];
}

/** 有会话号用会话号，新会话用「new:群编号」；两个都没有返回空串。 */
export function draftKey(sessionId: unknown, groupId: unknown): string;
/** 整理成能存的样子；没字也没附件返回 null。 */
export function normalizeDraft(value: unknown): ComposerDraft | null;
export function draftOf(state: GroupState, key: string): ComposerDraft | null;
/** 存一份；删空了等于清掉。 */
export function setDraft(state: GroupState, key: string, value: unknown): void;
export function clearDraft(state: GroupState, key: string): void;
export function draftEntries(state: GroupState): [string, ComposerDraft][];

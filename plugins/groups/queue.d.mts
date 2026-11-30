import type { GroupState } from './state.d.mts';

export interface QueuedSend {
  readonly id: string;
  readonly record: Readonly<Record<string, unknown>> & {
    readonly sessionId: string;
    readonly text: string;
  };
}

export function queueOf(state: GroupState, sessionId: string): readonly QueuedSend[];
export function queueView(state: GroupState, sessionId: string): { id: string; text: string }[];
export function enqueue(
  state: GroupState,
  record: Record<string, unknown> & { sessionId: string; text: string },
): QueuedSend;
export function takeQueued(state: GroupState, sessionId: string, id?: string): QueuedSend | null;
export function putBack(state: GroupState, sessionId: string, item: QueuedSend): void;
export function editQueued(state: GroupState, sessionId: string, id: string, text: string): boolean;
export function moveQueued(state: GroupState, sessionId: string, id: string, to: number): boolean;
/** 全部会话排着的话：落盘按会话一份份存。 */
export function queueEntries(state: GroupState): [string, readonly QueuedSend[]][];
/** 重启后放回上次没发的：只收带正文的，编号接着往后排。 */
export function restoreQueue(state: GroupState, sessionId: string, items: unknown): void;

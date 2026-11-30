import type { GroupState, SessionRecord } from './state.d.mts';

/** 前情最多带这么多字。 */
export declare const FORK_CONTEXT_MAX_CHARS: number;

/** 分出来之前的对话，拼成「谁：说了什么」；没有可带的返回空串。 */
export function forkTranscript(
  state: GroupState,
  session: SessionRecord | null,
  labelOf: (memberId: string) => string,
): string;

/** 分出来的会话里成员还没回过话：前面带上分出来之前的对话；否则原样。 */
export function withForkContext(
  state: GroupState,
  conversationId: string,
  memberId: string,
  text: string,
  labelOf: (memberId: string) => string,
): string;

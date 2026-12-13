import type { GroupState, MessageRecord, SessionRecord } from './state.d.mts';

/** 前情最多带这么多字。 */
export declare const FORK_CONTEXT_MAX_CHARS: number;

/** 分出来之前的对话，拼成「谁：说了什么」；没有可带的返回空串。skipMessageId 是正要说的这句，前情里不带它。 */
export function forkTranscript(
  state: GroupState,
  session: SessionRecord | null,
  labelOf: (memberId: string) => string,
  skipMessageId?: string,
): string;

/**
 * 侧边分叉要带走的前情：原会话最近一条压缩摘要（没有就从头）起、到分叉点（含）的全部对话。
 * options.toMessageId 是分叉点那句，找不到给 null；options.summary 由调用方自带的摘要顶替原会话的。
 */
export function sideForkSource(
  state: GroupState,
  session: SessionRecord | null,
  options?: { toMessageId?: string; summary?: string },
): { summary: string; at: number | null; messages: MessageRecord[] } | null;

/** 分出来的会话里成员还没回过话：前面带上分出来之前的对话；否则原样。skipMessageId 是正要说的这句。 */
export function withForkContext(
  state: GroupState,
  conversationId: string,
  memberId: string,
  text: string,
  labelOf: (memberId: string) => string,
  skipMessageId?: string,
): string;

/** 收起（回到这句之前）之后还会带上的历史；收起的条目和正要说的这句都不进来，一句都没留下给空串。 */
export function rewindTranscript(
  state: GroupState,
  session: SessionRecord | null,
  labelOf: (memberId: string) => string,
  skipMessageId?: string,
): string;

/** 收起之后头一回发给这个成员的话：前面带上没收起的历史；没有可带的历史就原样。 */
export function withRewindContext(
  state: GroupState,
  conversationId: string,
  text: string,
  labelOf: (memberId: string) => string,
  skipMessageId?: string,
): string;

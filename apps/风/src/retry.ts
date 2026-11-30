// 空回复 / 思考吃光输出额度 的识别、计数与催促文案。
import type { AgentMessage } from '@feng/agent-core';
import { cleanReportText } from '@feng/contracts';

export const EMPTY_REPLY_NUDGE =
  '你上一条回复是空的，活还没做完。接着按任务卡做完，最后把要交回的内容写出来。';
export const REASONING_BUDGET_NUDGE =
  '上一轮你把输出额度全花在思考上了，没给出结果；这次少想，直接调用工具一步一步看，看一段写一段结论。';

export type FailureKind = 'reasoning-budget' | 'empty-reply' | 'error' | 'aborted';
export type TurnKind = FailureKind | 'progress' | undefined;

/**
 * 一次运行共用的重试计数。
 * - consecutive：连续没有进展的重试次数，有文字或工具调用就清零。
 * - emptyRetries / nudges：同一段连续失败里，原样重试与催促各自用了几次。
 * - total：整次运行的总重试次数，防止死循环。
 */
export interface TurnCounters {
  consecutive: number;
  emptyRetries: number;
  nudges: number;
  total: number;
  emptyRetryLimit?: number;
  nudgeLimit?: number;
  timeoutNudgeLimit?: number;
  totalLimit?: number;
}

export type TurnAction =
  | { kind: 'retry'; reason: 'empty-reply' }
  | { kind: 'nudge'; reason: FailureKind; text: string }
  | { kind: 'progress' }
  | { kind: 'give-up'; reason: 'total-limit' | 'nudge-limit' | 'error' };

interface AssistantTurn {
  stopReason?: string;
  errorMessage?: string;
  content?: unknown;
  role?: string;
}

function asTurn(message: AgentMessage | undefined): AssistantTurn | undefined {
  if (message?.role !== 'assistant') return undefined;
  return message;
}

/** 错误原文里有 empty reply、reasoning、length 等字样，且 stopReason 是 error。 */
export function isReasoningBudgetError(message: AgentMessage | undefined): boolean {
  const turn = asTurn(message);
  if (turn?.stopReason !== 'error') return false;
  const text = (turn.errorMessage ?? '').toLowerCase();
  const empty = ['empty reply', 'answered nothing', '空回复', '没有给出', '没给出结果'];
  const thinking = ['reasoning', 'thinking', '思考', 'thinking budget'];
  const length = ['length', 'max_tokens', 'token limit', 'output', '额度', '输出'];
  return (
    empty.some((word) => text.includes(word)) &&
    (thinking.some((word) => text.includes(word)) || length.some((word) => text.includes(word)))
  );
}

/** 有非空文字或工具调用才算有进展；thinking 不算。 */
export function hasAssistantOutput(message: AgentMessage | undefined): boolean {
  const turn = asTurn(message);
  if (!turn) return false;
  const parts = Array.isArray(turn.content)
    ? (turn.content as { type?: string; text?: string }[])
    : [];
  return parts.some(
    (part) =>
      (part.type === 'text' && cleanReportText(part.text ?? '').trim().length > 0) ||
      part.type === 'toolCall',
  );
}

/** 分类最后一条助手消息；没有助手消息或已有文字/工具调用都算不需要处理。 */
export function classifyTurn(message: AgentMessage | undefined): TurnKind {
  const turn = asTurn(message);
  if (!turn) return undefined;
  if (hasAssistantOutput(turn as AgentMessage)) return 'progress';
  if (isReasoningBudgetError(message)) return 'reasoning-budget';
  // 任务卡：没有文字也没有工具调用时，不管 stopReason 是 stop 还是 error，都先按空回复处理。
  if (turn.stopReason === 'aborted') return 'aborted';
  return 'empty-reply';
}

/** 有进展后清空连续失败计数，但保留整次运行总次数。 */
export function resetConsecutive(counters: TurnCounters): void {
  counters.consecutive = 0;
  counters.emptyRetries = 0;
  counters.nudges = 0;
}

function countRetry(counters: TurnCounters, action: 'empty' | 'nudge'): void {
  counters.total += 1;
  counters.consecutive += 1;
  if (action === 'empty') counters.emptyRetries += 1;
  else counters.nudges += 1;
}

/**
 * 决定一条失败消息之后怎么办：
 * 空回复先原样重来两次，再催；思考超额度/超时沿用上一轮的催促话术。
 * 所有次数都记在同一个 counters 里，有进展就清零连续部分。
 */
export function planTurn(message: AgentMessage | undefined, counters: TurnCounters): TurnAction {
  const kind = classifyTurn(message);
  if (!kind || kind === 'progress') {
    resetConsecutive(counters);
    return { kind: 'progress' };
  }

  const emptyRetryLimit = counters.emptyRetryLimit ?? 2;
  const nudgeLimit = counters.nudgeLimit ?? 2;
  const timeoutNudgeLimit = counters.timeoutNudgeLimit ?? 1;
  const totalLimit = counters.totalLimit ?? 12;

  if (counters.total >= totalLimit) return { kind: 'give-up', reason: 'total-limit' };

  if (kind === 'empty-reply') {
    if (counters.emptyRetries < emptyRetryLimit) {
      countRetry(counters, 'empty');
      return { kind: 'retry', reason: 'empty-reply' };
    }
    if (counters.nudges >= nudgeLimit) return { kind: 'give-up', reason: 'nudge-limit' };
    const text = nudgeFor(kind);
    if (!text) return { kind: 'give-up', reason: 'error' };
    countRetry(counters, 'nudge');
    return { kind: 'nudge', reason: kind, text };
  }

  if (kind === 'aborted') {
    if (counters.nudges >= timeoutNudgeLimit) return { kind: 'give-up', reason: 'nudge-limit' };
    const text = nudgeFor(kind);
    if (!text) return { kind: 'give-up', reason: 'error' };
    countRetry(counters, 'nudge');
    return { kind: 'nudge', reason: kind, text };
  }

  if (kind === 'reasoning-budget') {
    if (counters.nudges >= nudgeLimit) return { kind: 'give-up', reason: 'nudge-limit' };
    const text = nudgeFor(kind);
    if (!text) return { kind: 'give-up', reason: 'error' };
    countRetry(counters, 'nudge');
    return { kind: 'nudge', reason: kind, text };
  }

  return { kind: 'give-up', reason: 'error' };
}

export function nudgeFor(kind: FailureKind): string | undefined {
  if (kind === 'reasoning-budget' || kind === 'aborted') return REASONING_BUDGET_NUDGE;
  if (kind === 'empty-reply') return EMPTY_REPLY_NUDGE;
  return undefined;
}

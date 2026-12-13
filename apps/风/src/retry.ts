// 空回复 / 思考吃光输出额度 的识别、计数与催促文案。
import type { AgentMessage } from '@feng/agent-core';
import { cleanReportText } from '@feng/contracts';

export const EMPTY_REPLY_NUDGE =
  '你上一条回复是空的，活还没做完。接着按任务卡做完，最后把要交回的内容写出来。';
export const REASONING_BUDGET_NUDGE =
  '上一轮你把输出额度全花在思考上了，没给出结果；这次少想，直接调用工具一步一步看，看一段写一段结论。';
/** 半截正文后中途断了：催一句接着说完，别从头重来、也别把半截当收工。 */
export const CONTINUE_NUDGE =
  '上一条回复被上游掐断在半截，接着说完，别从头重来，也别把已经写好的重复一遍。';

/** 上游要等超过这么久（毫秒）就不等，按现有卡住流程交回，免得到这儿空等下去。 */
export const MAX_RATE_LIMIT_WAIT_MS = 60_000;

export type FailureKind =
  | 'reasoning-budget'
  | 'empty-reply'
  | 'error'
  | 'aborted'
  /** 限流（429）或服务端出错（5xx）：要按 retry-after 等一等再重发。 */
  | 'rate-limited'
  /** 中途断了：上游回 error，但已经吐出半截正文。 */
  | 'interrupted'
  /** 模型额度用完：再发也是一样，直接放弃。 */
  | 'quota-exhausted'
  /** 连不上模型（拒绝连接、找不到地址、连接被断、超时）：有限退避后放弃。 */
  | 'unreachable';
export type TurnKind = FailureKind | 'progress' | undefined;

/**
 * 一次运行共用的重试计数。
 * - consecutive：连续没有进展的重试次数，有文字或工具调用就清零。
 * - emptyRetries / nudges：同一段连续失败里，原样重试与催促各自用了几次。
 * - total：整次运行的总重试次数，防止死循环；每段失败后有了真进展就退一格，零星的空回复攒不满上限。
 */
export interface TurnCounters {
  consecutive: number;
  emptyRetries: number;
  nudges: number;
  total: number;
  /** 限流、服务端出错时先等再重发的次数，不占空回复的重试名额。 */
  waitRetries?: number;
  emptyRetryLimit?: number;
  nudgeLimit?: number;
  timeoutNudgeLimit?: number;
  totalLimit?: number;
  waitRetryLimit?: number;
}

export type TurnAction =
  | { kind: 'retry'; reason: 'empty-reply' | 'rate-limited'; waitMs?: number }
  | { kind: 'nudge'; reason: FailureKind; text: string }
  | { kind: 'progress' }
  | {
      kind: 'give-up';
      reason:
        | 'total-limit'
        | 'nudge-limit'
        | 'error'
        /** 额度用完（含 429 且上游要等超过上限）。 */
        | 'quota-exhausted'
        /** 连不上模型，退避满次数。 */
        | 'unreachable'
        /** 限流或服务端出错，等满次数还是不行。 */
        | 'rate-limited';
    };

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

/** 正文（非 thinking、非工具调用）已经吐出来一段：中途断了时靠它判「有半截正文」。 */
export function hasPartialText(message: AgentMessage | undefined): boolean {
  const turn = asTurn(message);
  const parts = Array.isArray(turn?.content)
    ? (turn.content as { type?: string; text?: string }[])
    : [];
  return parts.some(
    (part) => part.type === 'text' && cleanReportText(part.text ?? '').trim().length > 0,
  );
}

/** 看门狗掐断的那条消息：watchdog.ts 的 timeoutMessage 统一带这个 errorMessage。 */
function isIdleTimeout(turn: AssistantTurn): boolean {
  return (turn.errorMessage ?? '').toLowerCase().includes('idle timeout');
}

/** 上游报的是限流（429）或服务端出错（5xx）：这类要等一等再重试，不能当空回复原样重发。 */
export function isRateLimitedError(message: AgentMessage | undefined): boolean {
  const turn = asTurn(message);
  if (turn?.stopReason !== 'error') return false;
  const text = turn.errorMessage ?? '';
  if (/\b(?:429|5\d\d)\b/u.test(text) === false) {
    return /rate.?limit|too many requests|overloaded|service unavailable|temporarily unavailable/i.test(
      text,
    );
  }
  return true;
}

/** 上游报的是额度用完：再发也是一样，不能当空回复原样重发。 */
export function isQuotaError(message: AgentMessage | undefined): boolean {
  const turn = asTurn(message);
  if (turn?.stopReason !== 'error') return false;
  return /RESOURCE_EXHAUSTED|usage.?limit|insufficient_quota|quota|余额不足|额度/iu.test(
    turn.errorMessage ?? '',
  );
}

/** 连不上模型：网络层的报错，不是模型没回话。 */
export function isUnreachableError(message: AgentMessage | undefined): boolean {
  const turn = asTurn(message);
  if (turn?.stopReason !== 'error') return false;
  return /ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|fetch failed|connection error/iu.test(
    turn.errorMessage ?? '',
  );
}

/** 上游给的等待时长：retry-after 头、或「Server requested 12s retry delay」这类原文。 */
export function retryAfterMsOf(message: AgentMessage | undefined): number | undefined {
  const text = asTurn(message)?.errorMessage ?? '';
  const toMs = (value: number, unit: string | undefined): number =>
    unit !== undefined && /^(?:ms|毫秒)$/i.test(unit) ? value : value * 1000;

  const millis = /retry[-_ ]?after[-_ ]?ms["']?\s*[:=]\s*(\d+(?:\.\d+)?)/i.exec(text);
  if (millis) return Number.parseFloat(millis[1] ?? '');
  const seconds = /retry[-_ ]?after["']?\s*[:=]\s*(\d+(?:\.\d+)?)\s*(ms|s|秒|毫秒)?/i.exec(text);
  if (seconds) return toMs(Number.parseFloat(seconds[1] ?? ''), seconds[2]);
  const requested = /server requested\s*(\d+(?:\.\d+)?)\s*(ms|s|秒|毫秒)\s*retry delay/i.exec(text);
  if (requested) return toMs(Number.parseFloat(requested[1] ?? ''), requested[2]);
  const again =
    /(?:try again|retry|重试)[^\d]{0,24}(\d+(?:\.\d+)?)\s*(ms|s|seconds?|秒|毫秒)/i.exec(text);
  if (again) return toMs(Number.parseFloat(again[1] ?? ''), again[2]);
  return undefined;
}

/**
 * 这次失败要等多久再重发：优先按上游给的 retry-after，没给就按已经等过的次数退避。
 * 超过 MAX_RATE_LIMIT_WAIT_MS 的返回 undefined：这种不等，按现有卡住流程交回。
 */
export function retryWaitMsOf(message: AgentMessage | undefined, attempt = 0): number | undefined {
  const waitMs = retryAfterMsOf(message) ?? Math.min(1000 * 2 ** attempt, MAX_RATE_LIMIT_WAIT_MS);
  return waitMs > MAX_RATE_LIMIT_WAIT_MS ? undefined : waitMs;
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
  // 已经吐出半截正文：中途断了要催一句接着说完，看门狗掐断的算超时；
  // 用户或外层主动停的不催，照旧当有进展收尾。
  if (hasPartialText(message)) {
    if (turn.stopReason === 'aborted') return isIdleTimeout(turn) ? 'aborted' : 'progress';
    if (turn.stopReason === 'error') return 'interrupted';
  }
  if (hasAssistantOutput(turn as AgentMessage)) return 'progress';
  if (isReasoningBudgetError(message)) return 'reasoning-budget';
  // 任务卡：没有文字也没有工具调用时，不管 stopReason 是 stop 还是 error，都先按空回复处理。
  if (turn.stopReason === 'aborted') return 'aborted';
  // 例外：额度用完直接放弃；连不上模型有限退避；上游回 429 或 5xx 先按 retry-after 等一等。
  // 都不能当空回复原样重发加催促，白烧额度还把真实原因盖掉。
  if (isQuotaError(message)) return 'quota-exhausted';
  if (isUnreachableError(message)) return 'unreachable';
  if (isRateLimitedError(message)) return 'rate-limited';
  return 'empty-reply';
}

/** 有进展后清空连续失败计数；整次运行总次数只在刚有过失败时退一格，重复调用不多退。 */
export function resetConsecutive(counters: TurnCounters): void {
  // 有真进展：整次运行的重试总数也退一格。只累加不退的话，长会话里零星几次空回复攒满 12 次就整件停下
  // （2026-12-09 t1809 摸底做了十几分钟、中间穿插着正常进展，照样被「空回复太多」掐掉）；
  // 一直没进展的连空回复照旧攒到上限才停，不白烧额度。
  if (counters.consecutive > 0 || counters.emptyRetries > 0 || counters.nudges > 0) {
    counters.total = Math.max(0, counters.total - 1);
  }
  counters.consecutive = 0;
  counters.emptyRetries = 0;
  counters.nudges = 0;
  counters.waitRetries = 0;
}

/** 空回复重发、催促前等多久：按连着第几次 2/4/8/16 秒退避，最长 20 秒；上游一时抽风时原样立刻重发多半还是空。 */
export function emptyReplyBackoffMs(consecutive: number): number {
  if (!Number.isFinite(consecutive) || consecutive <= 0) return 0;
  return Math.min(20_000, 2_000 * 2 ** (consecutive - 1));
}

function countRetry(counters: TurnCounters, action: 'empty' | 'nudge' | 'wait'): void {
  counters.total += 1;
  counters.consecutive += 1;
  if (action === 'empty') counters.emptyRetries += 1;
  else if (action === 'wait') counters.waitRetries = (counters.waitRetries ?? 0) + 1;
  else counters.nudges += 1;
}

/** 空回复：先原样重来两次，再催，催满就交回。 */
function planEmptyReply(
  counters: TurnCounters,
  emptyRetryLimit: number,
  nudgeLimit: number,
): TurnAction {
  if (counters.emptyRetries < emptyRetryLimit) {
    countRetry(counters, 'empty');
    return { kind: 'retry', reason: 'empty-reply' };
  }
  if (counters.nudges >= nudgeLimit) return { kind: 'give-up', reason: 'nudge-limit' };
  const text = nudgeFor('empty-reply');
  if (!text) return { kind: 'give-up', reason: 'error' };
  countRetry(counters, 'nudge');
  return { kind: 'nudge', reason: 'empty-reply', text };
}

/**
 * 决定一条失败消息之后怎么办：
 * 空回复先原样重来两次，再催；思考超额度/超时沿用上一轮的催促话术；
 * 额度用完直接放弃；限流、服务端出错、连不上模型按 retry-after 或退避先等再重发，等满次数或要等太久就放弃；
 * 中途断了（有半截正文）催一句接着说完，计入催促次数。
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
  const waitRetryLimit = counters.waitRetryLimit ?? 2;

  // 额度用完：再发也是一样，马上停手，把真实报错交给收尾写进卡住原因。
  if (kind === 'quota-exhausted') return { kind: 'give-up', reason: 'quota-exhausted' };

  if (counters.total >= totalLimit) return { kind: 'give-up', reason: 'total-limit' };

  // 限流、服务端出错、连不上模型：先按 retry-after 或退避等一等再重发，不占空回复的重试名额。
  // 上游要等超过 60 秒算额度用完；等满次数还不行就放弃，不再退回空回复那套白重试。
  if (kind === 'rate-limited' || kind === 'unreachable') {
    const waited = counters.waitRetries ?? 0;
    const waitMs = retryWaitMsOf(message, waited);
    if (waitMs === undefined) {
      return { kind: 'give-up', reason: kind === 'rate-limited' ? 'quota-exhausted' : kind };
    }
    if (waited < waitRetryLimit) {
      countRetry(counters, 'wait');
      return { kind: 'retry', reason: 'rate-limited', waitMs };
    }
    return { kind: 'give-up', reason: kind };
  }

  // 中途断了、已经吐出半截正文：催一句接着说完，计入现有的催促次数上限。
  if (kind === 'interrupted') {
    if (counters.nudges >= nudgeLimit) return { kind: 'give-up', reason: 'nudge-limit' };
    const text = nudgeFor(kind);
    if (!text) return { kind: 'give-up', reason: 'error' };
    countRetry(counters, 'nudge');
    return { kind: 'nudge', reason: kind, text };
  }

  if (kind === 'empty-reply') return planEmptyReply(counters, emptyRetryLimit, nudgeLimit);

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
  if (kind === 'interrupted') return CONTINUE_NUDGE;
  return undefined;
}

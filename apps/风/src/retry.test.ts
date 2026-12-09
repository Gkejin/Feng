// 覆盖：429/5xx 按 retry-after 等一等再重试、半截正文中途断了催一次、看门狗超时算超时、零星空回复有进展就退格、空回复重发前退避。
import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '@feng/agent-core';
import {
  classifyTurn,
  CONTINUE_NUDGE,
  emptyReplyBackoffMs,
  MAX_RATE_LIMIT_WAIT_MS,
  planTurn,
  resetConsecutive,
  retryWaitMsOf,
  type TurnCounters,
} from './retry.ts';

function assistantMessage(options: {
  stopReason?: string;
  errorMessage?: string;
  text?: string;
}): AgentMessage {
  return {
    role: 'assistant',
    content:
      options.text === undefined
        ? [{ type: 'thinking', thinking: 'x' }]
        : [{ type: 'text', text: options.text }],
    api: 'anthropic-messages',
    provider: 'magpie',
    model: 'group/group',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: options.stopReason ?? 'error',
    ...(options.errorMessage === undefined ? {} : { errorMessage: options.errorMessage }),
    timestamp: 1,
  } as unknown as AgentMessage;
}

function counters(): TurnCounters {
  return { consecutive: 0, emptyRetries: 0, nudges: 0, waitRetries: 0, total: 0 };
}

describe('限流与服务端出错先等再重试', () => {
  it('429 的空错误不当空回复：带 retry-after 等待，不占空回复重试名额', () => {
    const limited = assistantMessage({
      stopReason: 'error',
      errorMessage: '429 Too Many Requests; retry-after: 3',
    });
    expect(classifyTurn(limited)).toBe('rate-limited');

    const state = counters();
    expect(planTurn(limited, state)).toEqual({
      kind: 'retry',
      reason: 'rate-limited',
      waitMs: 3_000,
    });
    expect(state.emptyRetries).toBe(0);
    expect(state.waitRetries).toBe(1);
    expect(state.total).toBe(1);
  });

  it('5xx 没给 retry-after 时按次数退避，单次最长 60 秒', () => {
    const broken = assistantMessage({ errorMessage: '503 Service Unavailable' });
    expect(classifyTurn(broken)).toBe('rate-limited');
    expect(planTurn(broken, counters())).toEqual({
      kind: 'retry',
      reason: 'rate-limited',
      waitMs: 1_000,
    });
    expect(retryWaitMsOf(broken, 6)).toBe(MAX_RATE_LIMIT_WAIT_MS);
  });

  it('上游要等超过 60 秒的不等，算额度用完直接放弃', () => {
    const tooLong = assistantMessage({
      errorMessage: '429 rate limited; Server requested 120s retry delay (max: 60s)',
    });
    expect(retryWaitMsOf(tooLong)).toBeUndefined();

    const state = counters();
    expect(planTurn(tooLong, state)).toEqual({ kind: 'give-up', reason: 'quota-exhausted' });
    expect(state.emptyRetries).toBe(0);
    expect(state.total).toBe(0);
  });

  it('限流等满次数后直接放弃，不再退回空回复那套', () => {
    const limited = assistantMessage({ errorMessage: '503 Service Unavailable' });
    const state = counters();
    expect(planTurn(limited, state).kind).toBe('retry');
    expect(planTurn(limited, state).kind).toBe('retry');
    expect(planTurn(limited, state)).toEqual({ kind: 'give-up', reason: 'rate-limited' });
    expect(state.emptyRetries).toBe(0);
    expect(state.nudges).toBe(0);
  });
});

describe('额度用完和连不上模型', () => {
  it('额度类报错直接放弃，不重发也不催', () => {
    for (const errorMessage of [
      'RESOURCE_EXHAUSTED: Quota exceeded for model',
      'You have reached your usage limit',
      'insufficient_quota',
      '账户余额不足',
      '本月额度已用完',
    ]) {
      const turn = assistantMessage({ errorMessage });
      expect(classifyTurn(turn)).toBe('quota-exhausted');
      const state = counters();
      expect(planTurn(turn, state)).toEqual({ kind: 'give-up', reason: 'quota-exhausted' });
      expect(state.total).toBe(0);
    }
  });

  it('连不上模型先有限退避，满次数后放弃', () => {
    const turn = assistantMessage({
      errorMessage: 'fetch failed: connect ECONNREFUSED 127.0.0.1:443',
    });
    expect(classifyTurn(turn)).toBe('unreachable');
    const state = counters();
    expect(planTurn(turn, state)).toEqual({ kind: 'retry', reason: 'rate-limited', waitMs: 1_000 });
    expect(planTurn(turn, state)).toEqual({ kind: 'retry', reason: 'rate-limited', waitMs: 2_000 });
    expect(planTurn(turn, state)).toEqual({ kind: 'give-up', reason: 'unreachable' });
  });

  it('思考吃光输出额度不算额度用完', () => {
    const turn = assistantMessage({ errorMessage: 'empty reply: reasoning used the output 额度' });
    expect(classifyTurn(turn)).toBe('reasoning-budget');
  });
});

describe('半截正文的两种收尾', () => {
  it('error 带半截正文：催一次接着说完，计入催促上限', () => {
    const half = assistantMessage({
      stopReason: 'error',
      errorMessage: 'upstream closed the stream',
      text: '前半截正文',
    });
    expect(classifyTurn(half)).toBe('interrupted');

    const state = counters();
    expect(planTurn(half, state)).toEqual({
      kind: 'nudge',
      reason: 'interrupted',
      text: CONTINUE_NUDGE,
    });
    expect(state.nudges).toBe(1);
    expect(state.emptyRetries).toBe(0);
    expect(planTurn(half, state).kind).toBe('nudge');
    expect(state.nudges).toBe(2);
    expect(planTurn(half, state)).toEqual({ kind: 'give-up', reason: 'nudge-limit' });
  });

  it('看门狗超时带半截正文：算超时，走超时催促且只催一次', () => {
    const timeout = assistantMessage({
      stopReason: 'aborted',
      errorMessage: 'idle timeout',
      text: '前半截正文',
    });
    expect(classifyTurn(timeout)).toBe('aborted');

    const state = counters();
    expect(planTurn(timeout, state)).toMatchObject({ kind: 'nudge', reason: 'aborted' });
    expect(state.nudges).toBe(1);
    expect(planTurn(timeout, state)).toEqual({ kind: 'give-up', reason: 'nudge-limit' });
  });

  it('用户或外层主动停的带半截正文照旧当有进展', () => {
    const userStop = assistantMessage({
      stopReason: 'aborted',
      errorMessage: 'Request aborted by user',
      text: '前半截正文',
    });
    expect(classifyTurn(userStop)).toBe('progress');

    const state = counters();
    state.nudges = 1;
    expect(planTurn(userStop, state)).toEqual({ kind: 'progress' });
    expect(state.nudges).toBe(0);
  });
});

describe('有意行为不误改', () => {
  it('没文字也没工具调用的普通 error 仍按空回复处理', () => {
    const blank = assistantMessage({ errorMessage: 'empty reply from upstream' });
    expect(classifyTurn(blank)).toBe('empty-reply');
    expect(planTurn(blank, counters())).toEqual({ kind: 'retry', reason: 'empty-reply' });
  });

  it('有进展就清零，限流等待次数也一起清零', () => {
    const state = counters();
    state.waitRetries = 2;
    resetConsecutive(state);
    expect(state.waitRetries).toBe(0);
  });
});

describe('零星空回复不攒满整次上限，连着空回复先退避', () => {
  it('刚有过失败、有了进展才退一格，同一次进展重复清零不多退，也不退成负数', () => {
    const state = counters();
    state.total = 5;
    state.consecutive = 2;
    state.emptyRetries = 2;
    resetConsecutive(state);
    expect(state.total).toBe(4);
    resetConsecutive(state);
    expect(state.total).toBe(4);

    const fresh = counters();
    fresh.consecutive = 1;
    resetConsecutive(fresh);
    expect(fresh.total).toBe(0);
  });

  it('空回复一次、进展一次交替跑很久，也不触发整次运行上限', () => {
    const blank = assistantMessage({ stopReason: 'stop' });
    const done = assistantMessage({ stopReason: 'stop', text: '这一步做完了' });
    const state = counters();
    for (let round = 0; round < 50; round += 1) {
      expect(planTurn(blank, state)).toEqual({ kind: 'retry', reason: 'empty-reply' });
      expect(planTurn(done, state)).toEqual({ kind: 'progress' });
    }
    expect(state.total).toBe(0);
  });

  it('一直没有进展照旧在这一段的催促上限停下，不白烧额度', () => {
    const blank = assistantMessage({ stopReason: 'stop' });
    const state = counters();
    const kinds = Array.from({ length: 5 }, () => planTurn(blank, state).kind);
    expect(kinds).toEqual(['retry', 'retry', 'nudge', 'nudge', 'give-up']);
  });

  it('重发前等多久：连着第几次就按 2/4/8/16 秒翻倍，最长 20 秒，没失败不等', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(emptyReplyBackoffMs)).toEqual([
      0, 2_000, 4_000, 8_000, 16_000, 20_000, 20_000,
    ]);
    expect(emptyReplyBackoffMs(Number.NaN)).toBe(0);
  });
});

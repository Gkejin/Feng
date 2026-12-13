import { describe, expect, it } from 'vitest';

const { createTurnState, translateEvent } =
  await import('../../plugins/member-claude/agent/stream-json.mjs');

describe('member-claude 的额度事件', () => {
  it('rate_limit_info 的 five_hour 转成额度事件，重置时刻从秒换成毫秒', () => {
    const result = translateEvent(
      {
        type: 'assistant',
        parent_tool_use_id: null,
        rate_limit_info: { resetsAt: 1764938400, rateLimitType: 'five_hour' },
        message: { content: [] },
      },
      createTurnState(),
    );
    expect(result.updates).toEqual([
      { type: 'quota', window: 'five_hour', resetAt: 1764938400000, source: 'auto_error' },
    ]);
  });

  it('错误结果里的 seven_day 映射成 weekly', () => {
    const result = translateEvent(
      {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        error: {
          apiErrorParams: {
            rate_limit_info: { resetsAt: 1764938400, rateLimitType: 'seven_day' },
          },
        },
      },
      createTurnState(),
    );
    expect(result.updates).toEqual([
      { type: 'quota', window: 'weekly', resetAt: 1764938400000, source: 'auto_error' },
    ]);
  });

  it('缺 resetsAt 不出额度事件，原有事件照旧', () => {
    const result = translateEvent(
      {
        type: 'assistant',
        parent_tool_use_id: null,
        rate_limit_info: { rateLimitType: 'five_hour' },
        message: { content: [{ type: 'text', text: '照常回复' }] },
      },
      createTurnState(),
    );
    expect(result.updates).toEqual([
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '照常回复' } },
    ]);
  });
});

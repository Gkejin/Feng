import { describe, expect, it } from 'vitest';
import { withWebSearch } from './cli.ts';

type Stream = Parameters<typeof withWebSearch>[0];

function recorder(): { stream: Stream; seen: unknown[] } {
  const seen: unknown[] = [];
  const stream = ((_model: unknown, _context: unknown, options: unknown) => {
    seen.push(options);
    return undefined as never;
  }) as unknown as Stream;
  return { stream, seen };
}

const call = (stream: Stream, api: string, options: object) =>
  (stream as unknown as (m: unknown, c: unknown, o: unknown) => unknown)({ api }, {}, options);

describe('请求里写明允许联网', () => {
  it('OpenAI 兼容接口带上 web_search_options，原有采样参数留着', () => {
    const { stream, seen } = recorder();
    call(withWebSearch(stream, true), 'openai-completions', {
      samplingParams: { prompt_cache_key: 's1' },
    });
    expect(seen[0]).toEqual({ samplingParams: { prompt_cache_key: 's1', web_search_options: {} } });
  });

  it('Anthropic 接口不动', () => {
    const { stream, seen } = recorder();
    call(withWebSearch(stream, true), 'anthropic-messages', { maxRetries: 1 });
    expect(seen[0]).toEqual({ maxRetries: 1 });
  });

  it('设置里关掉就原样不带', () => {
    const { stream, seen } = recorder();
    call(withWebSearch(stream, false), 'openai-completions', {});
    expect(seen[0]).toEqual({});
  });
});

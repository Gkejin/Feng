import { describe, expect, it } from 'vitest';
import { chatCompletionsUrl, OpenAiClient, redact } from '../src/llm/openai.ts';
import { LlmError } from '../src/llm/types.ts';
import { costOf } from '../src/llm/pricing.ts';

interface Call {
  url: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

function sse(events: unknown[], { split = 7 } = {}): ReadableStream<Uint8Array> {
  const raw = events
    .map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`)
    .join('');
  const bytes = new TextEncoder().encode(raw);
  let i = 0;
  return new ReadableStream({
    pull(c) {
      if (i >= bytes.length) return c.close();
      c.enqueue(bytes.slice(i, i + split));
      i += split;
    },
  });
}

function mockFetch(responses: (() => Response)[]) {
  const calls: Call[] = [];
  const f = ((url: string, init: RequestInit) => {
    calls.push({
      url,
      body: JSON.parse(init.body as string) as Record<string, unknown>,
      headers: init.headers as Record<string, string>,
    });
    const r = responses.shift();
    if (!r) return Promise.reject(new Error('no more responses'));
    return Promise.resolve(r());
  }) as unknown as typeof fetch;
  return { f, calls };
}

const delta = (content: string) => ({ choices: [{ delta: { content } }] });
const opts = (f: typeof fetch) => ({
  baseUrl: 'https://api.example.com/v1/',
  apiKey: 'sk-test',
  model: 'm1',
  fetch: f,
  sleep: () => Promise.resolve(),
});

describe('OpenAiClient', () => {
  it('地址拼接', () => {
    expect(chatCompletionsUrl('https://a.com/v1/')).toBe('https://a.com/v1/chat/completions');
    expect(chatCompletionsUrl('https://a.com/api/chat/completions')).toBe(
      'https://a.com/api/chat/completions',
    );
  });

  it('非流式：读取正文与用量，去掉思考块', async () => {
    const { f, calls } = mockFetch([
      () =>
        Response.json({
          model: 'm1-0601',
          choices: [{ message: { content: '<think>嗯</think>{"a":1}' }, finish_reason: 'stop' }],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 20,
            prompt_tokens_details: { cached_tokens: 60 },
          },
        }),
    ]);
    const c = new OpenAiClient(opts(f));
    const r = await c.chat({ messages: [{ role: 'user', content: 'hi' }], json: true });
    expect(r.text).toBe('{"a":1}');
    expect(r.usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      cachedTokens: 60,
      estimated: false,
    });
    expect(r.model).toBe('m1-0601');
    expect(calls[0]!.url).toBe('https://api.example.com/v1/chat/completions');
    expect(calls[0]!.body.response_format).toEqual({ type: 'json_object' });
    expect(calls[0]!.headers.authorization).toBe('Bearer sk-test');
  });

  it('流式：逐段回调，忽略 reasoning_content，读取末尾用量', async () => {
    const { f, calls } = mockFetch([
      () =>
        new Response(
          sse([
            { choices: [{ delta: { reasoning_content: '先想想' } }] },
            delta('林舟'),
            delta('推开<thi'),
            delta('nk>不该出现</think>门。'),
            { choices: [{ delta: {}, finish_reason: 'stop' }] },
            {
              choices: [],
              usage: { prompt_tokens: 50, completion_tokens: 6, prompt_cache_hit_tokens: 10 },
            },
            '[DONE]',
          ]),
        ),
    ]);
    const parts: string[] = [];
    const r = await new OpenAiClient(opts(f)).chat({
      messages: [{ role: 'user', content: 'x' }],
      onDelta: (d) => parts.push(d),
    });
    expect(parts.join('')).toBe('林舟推开门。');
    expect(r.text).toBe('林舟推开门。');
    expect(r.finishReason).toBe('stop');
    expect(r.usage.cachedTokens).toBe(10);
    expect(calls[0]!.body.stream).toBe(true);
    expect(calls[0]!.body.stream_options).toEqual({ include_usage: true });
  });

  it('服务商不认识 stream_options 时去掉重试，并报告', async () => {
    const { f, calls } = mockFetch([
      () =>
        Response.json(
          { error: { message: 'Unrecognized request argument: stream_options' } },
          { status: 400 },
        ),
      () => new Response(sse([delta('好'), '[DONE]'])),
    ]);
    const r = await new OpenAiClient(opts(f)).chat({
      messages: [{ role: 'user', content: 'x' }],
      onDelta: () => undefined,
    });
    expect(r.fallbacks).toEqual(['stream_usage']);
    expect(calls[1]!.body.stream_options).toBeUndefined();
    expect(r.usage.estimated).toBe(true);
  });

  it('不支持 response_format 时退回普通文本', async () => {
    const { f, calls } = mockFetch([
      () =>
        Response.json({ error: { message: 'response_format is not supported' } }, { status: 400 }),
      () => Response.json({ choices: [{ message: { content: '{"ok":true}' } }] }),
    ]);
    const r = await new OpenAiClient(opts(f)).chat({
      messages: [{ role: 'user', content: 'x' }],
      json: true,
    });
    expect(r.fallbacks).toEqual(['json_mode']);
    expect(calls[1]!.body.response_format).toBeUndefined();
  });

  it('429 与 5xx 自动重试，401 不重试且不泄露 Key', async () => {
    const { f, calls } = mockFetch([
      () => new Response('busy', { status: 429, headers: { 'retry-after': '1' } }),
      () => new Response('oops', { status: 502 }),
      () => Response.json({ choices: [{ message: { content: 'ok' } }] }),
    ]);
    expect(
      (await new OpenAiClient(opts(f)).chat({ messages: [{ role: 'user', content: 'x' }] })).text,
    ).toBe('ok');
    expect(calls).toHaveLength(3);

    const bad = mockFetch([
      () => Response.json({ error: { message: 'Incorrect API key sk-test' } }, { status: 401 }),
    ]);
    const err = (await new OpenAiClient(opts(bad.f))
      .chat({ messages: [{ role: 'user', content: 'x' }] })
      .catch((e: unknown) => e)) as LlmError;
    expect(err).toBeInstanceOf(LlmError);
    expect(err.kind).toBe('auth');
    expect(err.message).not.toContain('sk-test');
    expect(bad.calls).toHaveLength(1);
  });

  it('流式中途断开：带回已收到的正文，不重试', async () => {
    let i = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        i += 1;
        if (i === 1)
          c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(delta('写到一半'))}\n\n`));
        else c.error(new TypeError('socket hang up'));
      },
    });
    const { f, calls } = mockFetch([() => new Response(body)]);
    const err = (await new OpenAiClient(opts(f))
      .chat({ messages: [{ role: 'user', content: 'x' }], onDelta: () => undefined })
      .catch((e: unknown) => e)) as LlmError;
    expect(err.kind).toBe('network');
    expect(err.partial).toBe('写到一半');
    expect(calls).toHaveLength(1);
  });

  it('可以中止', async () => {
    const ctl = new AbortController();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(delta('开头'))}\n\n`));
      },
    });
    const f = ((_u: string, init: RequestInit) => {
      const res = new Response(body);
      init.signal?.addEventListener('abort', () => {
        body.cancel().catch(() => undefined);
      });
      return Promise.resolve(res);
    }) as unknown as typeof fetch;
    const p = new OpenAiClient(opts(f)).chat({
      messages: [{ role: 'user', content: 'x' }],
      signal: ctl.signal,
      onDelta: () => ctl.abort(),
    });
    const err = (await p.catch((e: unknown) => e)) as LlmError;
    expect(err.kind).toBe('aborted');
    expect(err.partial).toBe('开头');
  });

  it('redact 与计价', () => {
    expect(redact('key=sk-abcdef!', 'sk-abcdef')).toBe('key=***!');
    expect(
      costOf(
        { inputTokens: 1_000_000, cachedTokens: 400_000, outputTokens: 500_000 },
        { input: 2, cachedInput: 0.5, output: 8, currency: 'CNY' },
      ),
    ).toBeCloseTo(1.2 + 0.2 + 4);
    expect(costOf({ inputTokens: 1, cachedTokens: 0, outputTokens: 1 }, null)).toBeNull();
  });
});

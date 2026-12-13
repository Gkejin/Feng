import { describe, expect, it } from 'vitest';
import { HostCallClient, defaultLlmFactory, parseReply, toAnthropic } from '../src/llm/gateway.ts';
import { OpenAiClient } from '../src/llm/openai.ts';
import { LlmError } from '../src/llm/types.ts';
import { NovelStore } from '../src/store/store.ts';
import { FakeGateway, service } from './helpers.ts';

const profile = () =>
  NovelStore.memory().createProfile({ name: 'p', serviceId: 'svc', model: 'm1' });
const openaiReply = (text: string) => ({
  ok: true as const,
  status: 200,
  body: {
    choices: [{ message: { content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
    model: 'm1',
  },
});

describe('经风代发的客户端', () => {
  it('一次拿整段，回调一次 onDelta，带上用量', async () => {
    const gw = new FakeGateway();
    gw.replies.push(openaiReply('<think>想想</think>他走了。'));
    const c = new HostCallClient({ profile: profile(), service: service(), gateway: gw });
    const deltas: string[] = [];
    const r = await c.chat({
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: (d) => deltas.push(d),
    });
    expect(r.text).toBe('他走了。');
    expect(deltas).toEqual(['他走了。']);
    expect(r.usage.inputTokens).toBe(10);
    expect(c.segmentWords).toBe(800);
  });

  it('服务商不认 JSON 模式就去掉再试；429 和 5xx 重试', async () => {
    const gw = new FakeGateway();
    gw.replies.push(
      { ok: false, reason: '服务商返回了 400，没取到回话' },
      { ok: false, reason: '服务商返回了 429，没取到回话' },
      openaiReply('{"a":1}'),
    );
    const c = new HostCallClient({
      profile: profile(),
      service: service(),
      gateway: gw,
      sleep: () => Promise.resolve(),
    });
    const r = await c.chat({ messages: [{ role: 'user', content: 'x' }], json: true });
    expect(r.fallbacks).toEqual(['json_mode']);
    expect(gw.calls[0]!.body['response_format']).toBeDefined();
    expect(gw.calls[1]!.body['response_format']).toBeUndefined();
    expect(gw.calls).toHaveLength(3);
  });

  it('外壳的中文原因认成对应的错误；接近 30 秒的失败当超时', async () => {
    const gw = new FakeGateway();
    gw.replies.push({ ok: false, reason: '服务商返回了 401，没取到回话' });
    const c = new HostCallClient({ profile: profile(), service: service(), gateway: gw });
    await expect(c.chat({ messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({
      kind: 'auth',
    });
    let t = 0;
    gw.replies.push(() => {
      t += 29_000;
      return Promise.resolve({ ok: false, reason: '连不上这个服务，检查网络或服务地址' });
    });
    const slow = new HostCallClient({
      profile: profile(),
      service: service(),
      gateway: gw,
      clock: () => t,
    });
    const err = await slow
      .chat({ messages: [{ role: 'user', content: 'x' }] })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect((err as LlmError).kind).toBe('timeout');
  });

  it('点停止时不等外壳回话', async () => {
    const gw = new FakeGateway();
    gw.replies.push(() => new Promise(() => undefined));
    const c = new HostCallClient({ profile: profile(), service: service(), gateway: gw });
    const ac = new AbortController();
    const p = c.chat({ messages: [{ role: 'user', content: 'x' }], signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('Anthropic：system 单独放、同角色合并、温度不超过 1', async () => {
    const gw = new FakeGateway([service({ type: 'anthropic' })]);
    gw.replies.push({
      ok: true,
      status: 200,
      body: {
        content: [{ type: 'text', text: '好' }],
        usage: { input_tokens: 3, output_tokens: 1 },
        stop_reason: 'end_turn',
      },
    });
    const p = { ...profile(), temperature: 1.3 };
    const c = new HostCallClient({
      profile: p,
      service: service({ type: 'anthropic' }),
      gateway: gw,
    });
    const r = await c.chat({
      messages: [
        { role: 'system', content: 's' },
        { role: 'user', content: 'a' },
        { role: 'user', content: 'b' },
      ],
    });
    expect(r.text).toBe('好');
    expect(gw.calls[0]!.path).toBe('/messages');
    expect(gw.calls[0]!.body['temperature']).toBe(1);
    expect(gw.calls[0]!.body['messages']).toEqual([{ role: 'user', content: 'a\n\nb' }]);
    expect(toAnthropic([{ role: 'assistant', content: 'x' }]).messages[0]!.role).toBe('user');
  });

  it('读回包：两种格式、缺用量时为 null', () => {
    expect(
      parseReply({ choices: [{ message: { content: 'x' } }] }, 'openai-compatible'),
    ).toMatchObject({ text: 'x', usage: null });
    expect(
      parseReply(
        {
          content: [
            { type: 'text', text: 'a' },
            { type: 'text', text: 'b' },
          ],
        },
        'anthropic',
      ).text,
    ).toBe('ab');
  });

  it('免密的 OpenAI 兼容服务由插件直连（能流式），别的走代发', () => {
    const gw = new FakeGateway();
    gw.fetch = () => Promise.resolve(new Response(''));
    const f = defaultLlmFactory(gw);
    expect(
      f(profile(), service({ keyless: true, baseUrl: 'http://127.0.0.1:11434/v1' })),
    ).toBeInstanceOf(OpenAiClient);
    expect(f(profile(), service())).toBeInstanceOf(HostCallClient);
    expect(f(profile(), service({ keyless: true, type: 'anthropic' }))).toBeInstanceOf(
      HostCallClient,
    );
  });
});

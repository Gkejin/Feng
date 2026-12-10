// 思考开关：anthropic-messages 关思考要把 disabled 写进请求；空签名思考块按思考块回传。
import { describe, expect, it } from 'vitest';
import {
  createAssistantMessageEventStream,
  streamSimple,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Model,
} from '@earendil-works/pi-ai/compat';
import { runCli, type Settings } from './cli.ts';

const settings: Settings = {
  模型: {
    服务: 'magpie',
    接口: 'anthropic-messages',
    地址: 'http://127.0.0.1:3425',
    模型名: 'group/group',
    密钥: 'test-key-not-real',
    上下文窗口: 200000,
    单次最多输出: 32000,
  },
  工具: {},
};

function assistant(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: 'done' }],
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
    stopReason: 'stop',
    timestamp: 0,
    ...overrides,
  };
}

function streamOf(final: AssistantMessage): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: 'start', partial: assistant({ content: [] }) });
    stream.push({ type: 'done', reason: 'stop', message: final });
  });
  return stream;
}

/** 真跑一次 cli，把它交给流式函数的模型定义截下来。 */
async function captureModel(override: Partial<Settings['模型']> = {}): Promise<Model<string>> {
  let captured: Model<string> | undefined;
  await runCli(
    { task: '看模型定义' },
    {
      settings: { ...settings, 模型: { ...settings.模型, ...override } },
      streamFn: (model) => {
        captured = model;
        return streamOf(assistant());
      },
      log: () => undefined,
    },
  );
  if (!captured) throw new Error('没有拿到模型定义');
  return captured;
}

/** 假 fetch 截住 pi-ai 写出去的请求体；错误响应让流立刻结束。 */
async function requestBody(
  model: Model<string>,
  messages: Record<string, unknown>[] = [],
): Promise<Record<string, unknown>> {
  let body = '';
  const fetchStub = (_url: unknown, init?: { body?: unknown }) => {
    body = typeof init?.body === 'string' ? init.body : '';
    return Promise.resolve(
      new Response('{"type":"error","error":{"type":"invalid_request_error","message":"stop"}}', {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  const context = {
    messages: [
      ...messages,
      { role: 'user', content: [{ type: 'text', text: '你好' }], timestamp: 0 },
    ],
  };
  const stream = streamSimple(model, context as never, {
    apiKey: 'test-key-not-real',
    fetch: fetchStub,
  });
  for await (const event of stream) {
    void event;
  }
  return JSON.parse(body) as Record<string, unknown>;
}

const emptySignatureThinking = {
  role: 'assistant',
  content: [{ type: 'thinking', thinking: '想了一下', thinkingSignature: '' }],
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
  stopReason: 'stop',
  timestamp: 0,
};

describe('思考开关写进请求', () => {
  it('anthropic-messages 关思考时请求带 thinking.type=disabled', async () => {
    const model = await captureModel();
    expect(model.reasoning).toBe(true);
    const body = await requestBody(model);
    expect(body.thinking).toEqual({ type: 'disabled' });
  });

  it('openai 系接口请求不变：模型 reasoning 仍为假，不发 thinking 字段', async () => {
    const model = await captureModel({ 接口: 'openai-completions' });
    expect(model.reasoning).toBe(false);
    const body = await requestBody(model);
    expect(body.thinking).toBeUndefined();
  });
});

describe('空签名思考块', () => {
  it('允许空签名时按 thinking 块原样回传，不允许时降成普通文字', async () => {
    const model = await captureModel();
    const base = { ...model, reasoning: true };
    const allowed = await requestBody(
      { ...base, compat: { allowEmptySignature: true } } as unknown as Model<string>,
      [emptySignatureThinking],
    );
    const plain = await requestBody(base, [emptySignatureThinking]);
    const allowedMessages = allowed.messages as { content: { type: string }[] }[];
    const plainMessages = plain.messages as { content: { type: string }[] }[];
    const historyOf = (messages: { content: { type: string }[] }[]) =>
      messages.find((message) => Array.isArray(message.content) && message.content.length === 1)
        ?.content[0]?.type;
    expect(historyOf(allowedMessages)).toBe('thinking');
    expect(historyOf(plainMessages)).toBe('text');
  });
});

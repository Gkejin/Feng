// 历史思考块回传与请求里的思考参数：空签名思考块原样回传，不发 thinking disabled。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createAssistantMessageEventStream,
  streamSimple,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Model,
} from '@earendil-works/pi-ai/compat';
import { runCli, type Settings } from './cli.ts';
import { EMPTY_FINAL_NUDGE } from './repeat-guard.ts';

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

interface CapturedRequest {
  model: Model<string>;
  context: { messages: unknown[] };
  options: Record<string, unknown>;
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function sessionsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'thinking-request-'));
  tempDirs.push(dir);
  return dir;
}

/** 真跑一次 cli，截下指定那一轮交给流函数的模型、消息和选项。 */
async function captureRequest(
  first: AssistantMessage,
  callIndex = 2,
  override: Partial<Settings['模型']> = {},
): Promise<CapturedRequest> {
  let calls = 0;
  let captured: CapturedRequest | undefined;
  await runCli(
    { task: '读文件' },
    {
      settings: { ...settings, 模型: { ...settings.模型, ...override } },
      sessionsDir: sessionsDir(),
      log: () => undefined,
      streamFn: (model, context, options) => {
        calls += 1;
        if (calls === callIndex) {
          captured = {
            model,
            context: context as unknown as { messages: unknown[] },
            options: options as unknown as Record<string, unknown>,
          };
        }
        return streamOf(
          calls === 1 ? first : assistant({ content: [{ type: 'text', text: '状态：做完' }] }),
        );
      },
    },
  );
  if (!captured) throw new Error('没有拿到要截的请求');
  return captured;
}

/** 用截下的真实选项（含 onPayload）写一次请求体，假 fetch 让流立刻结束。 */
async function requestBody(captured: CapturedRequest): Promise<Record<string, unknown>> {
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
  const stream = streamSimple(captured.model, captured.context as never, {
    ...captured.options,
    apiKey: 'test-key-not-real',
    fetch: fetchStub,
  });
  for await (const event of stream) void event;
  return JSON.parse(body) as Record<string, unknown>;
}

interface WireMessage {
  role?: string;
  content?: { type?: string; text?: string; thinking?: string; signature?: string }[];
}

describe('历史思考块原样回传', () => {
  it('空签名思考块发下一轮时仍是思考块，内容和空签名都不变', async () => {
    const first = assistant({
      content: [
        { type: 'thinking', thinking: ' ', thinkingSignature: '' },
        { type: 'thinking', thinking: '想了一下', thinkingSignature: '' },
        { type: 'text', text: '我先读文件' },
      ] as AssistantMessage['content'],
    });
    const captured = await captureRequest(first);
    const body = await requestBody(captured);
    const messages = body.messages as WireMessage[];
    const thinkingBlocks = messages.flatMap((message) =>
      message.role === 'assistant' && Array.isArray(message.content)
        ? message.content.filter((block) => block.type === 'thinking')
        : [],
    );
    expect(thinkingBlocks).toEqual([
      { type: 'thinking', thinking: ' ', signature: '' },
      { type: 'thinking', thinking: '想了一下', signature: '' },
    ]);
  });
});

describe('请求不带关思考参数', () => {
  it('anthropic-messages 请求里没有 thinking disabled', async () => {
    const captured = await captureRequest(
      assistant({ content: [{ type: 'text', text: '状态：做完' }] }),
      1,
    );
    const body = await requestBody(captured);
    expect(body.thinking).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('"type":"disabled"');
  });
});

describe('连着空回的催促不连排', () => {
  it('两次空回后会话历史里只有一条同文催促', async () => {
    const blank = () =>
      assistant({ content: [{ type: 'thinking', thinking: 'x' }] as AssistantMessage['content'] });
    let calls = 0;
    const dir = sessionsDir();
    await runCli(
      { task: '读文件' },
      {
        settings,
        sessionsDir: dir,
        streamFn: () => {
          calls += 1;
          return streamOf(blank());
        },
        sleepFn: () => Promise.resolve(),
        log: () => undefined,
      },
    );
    expect(calls).toBe(7);
    const { readdirSync, readFileSync } = await import('node:fs');
    const history = readdirSync(dir)
      .map((name) => readFileSync(join(dir, name), 'utf8'))
      .join('\n');
    const nudges = history
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as WireMessage)
      .filter(
        (item) =>
          item.role === 'user' &&
          item.content?.some((part) => part.type === 'text' && part.text === EMPTY_FINAL_NUDGE),
      );
    expect(nudges).toHaveLength(1);
  });
});

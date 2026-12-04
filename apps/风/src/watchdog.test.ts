// 请求额度与 length 续写的测试：复现「19.5 万 token 时输出被夹到几百、停在 length」的现场。
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Message,
} from '@earendil-works/pi-ai';
import type { AnyApiModel, StreamFn } from '@feng/agent-core';
import { runCli, type Settings } from './cli.ts';
import {
  LENGTH_CONTINUE_NUDGE,
  MAX_LENGTH_CONTINUATIONS,
  MIN_OUTPUT_TOKENS,
  normalizeRequestModel,
  withIdleWatchdog,
  withLengthContinuation,
} from './watchdog.ts';

function model(contextWindow = 200000, maxTokens = 384000): AnyApiModel {
  return {
    id: 'group/group',
    name: 'group/group',
    api: 'anthropic-messages',
    provider: 'magpie',
    baseUrl: 'http://127.0.0.1:3425',
    input: ['text', 'image'],
    reasoning: false,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens,
  };
}

function assistantMessage(
  text: string,
  stopReason: AssistantMessage['stopReason'] = 'stop',
  output = 100,
): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'anthropic-messages',
    provider: 'magpie',
    model: 'group/group',
    usage: {
      input: 100,
      output,
      cacheRead: 195000,
      cacheWrite: 0,
      totalTokens: 195000 + 100 + output,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: Date.now(),
  };
}

/** 一次请求只给一条回复；多次请求由调用方在 StreamFn 里按次数返回。 */
function streamOf(final: AssistantMessage): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: 'start', partial: assistantMessage('', 'stop', 0) });
    stream.push({
      type: 'done',
      reason: final.stopReason === 'toolUse' ? 'toolUse' : 'stop',
      message: final,
    });
  });
  return stream;
}

function emptyContext(): never {
  return { messages: [] } as never;
}

const settings: Settings = {
  模型: {
    服务: 'magpie',
    接口: 'anthropic-messages',
    地址: 'http://127.0.0.1:3425',
    模型名: 'group/group',
    密钥: 'test-key-not-real',
    上下文窗口: 200000,
    单次最多输出: 384000,
  },
  工具: {},
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  while (cleanups.length > 0) cleanups.pop()?.();
});

function tempSessionsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-watchdog-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function collect(stream: AssistantMessageEventStream): Promise<AssistantMessage> {
  for await (const event of stream) {
    void event; // 等最后一个事件，结果从 result() 取。
  }
  return stream.result();
}

describe('请求额度不被窗口挤掉', () => {
  it('窗口交给上游，输出额度留一个下限', () => {
    const request = normalizeRequestModel(model(200000, 384000));
    expect(request.contextWindow).toBe(0);
    expect(request.maxTokens).toBe(384000);

    const tiny = normalizeRequestModel(model(200000, 10));
    expect(tiny.maxTokens).toBe(MIN_OUTPUT_TOKENS);
  });
});

describe('length 截断自动续写', () => {
  it('半截正文加一句接着写再请求，最后合完整回复', async () => {
    const contexts: { messages?: Message[] }[] = [];
    let calls = 0;
    const inner: StreamFn = (_m, context) => {
      contexts.push(context);
      calls += 1;
      return streamOf(
        calls === 1
          ? assistantMessage('前半截', 'length', 517)
          : assistantMessage('，后半截写完。', 'stop', 800),
      );
    };
    const stream = await withLengthContinuation(inner)(model(), emptyContext(), {});
    const result = await collect(stream);

    expect(contexts).toHaveLength(2);
    expect(result.stopReason).toBe('stop');
    const text = result.content
      .flatMap((part) => (part.type === 'text' ? [part.text] : []))
      .join('');
    expect(text).toBe('前半截，后半截写完。');
    expect(result.usage.output).toBe(517 + 800);
    const second = contexts[1].messages ?? [];
    expect(second.some((message) => message.role === 'assistant')).toBe(true);
    expect(JSON.stringify(second)).toContain(LENGTH_CONTINUE_NUDGE);
  });

  it('一直 length 也只在有限次内续写，不无限追加请求', async () => {
    let calls = 0;
    const inner: StreamFn = () => {
      calls += 1;
      return streamOf(assistantMessage('半截', 'length', 517));
    };
    const stream = await withLengthContinuation(inner)(model(), emptyContext(), {});
    const result = await collect(stream);

    expect(calls).toBe(MAX_LENGTH_CONTINUATIONS + 1);
    expect(result.stopReason).toBe('length');
  });

  it('现场复现：19.5 万上下文、517 token 截断后接着写，不按窗口压缩', async () => {
    const requests: { contextWindow: number; maxTokens: number }[] = [];
    let mainCalls = 0;
    const streamFn: StreamFn = (requestModel) => {
      requests.push({
        contextWindow: requestModel.contextWindow,
        maxTokens: requestModel.maxTokens ?? 0,
      });
      mainCalls += 1;
      if (mainCalls === 1) {
        // 现场：最后一条回复只出了 517 token，stopReason 是 length。
        return streamOf(assistantMessage('报告写到一半', 'length', 517));
      }
      return streamOf(assistantMessage('，后面接着写完。', 'stop', 3000));
    };
    const lines: string[] = [];
    const sessionsDir = tempSessionsDir();
    const code = await runCli(
      { task: '写最终报告' },
      { settings, streamFn, sessionsDir, log: (line) => lines.push(line) },
    );

    expect(code).toBe(0);
    expect(mainCalls).toBe(2);
    expect(requests.every((request) => request.contextWindow === 0)).toBe(true);
    expect(requests.every((request) => request.maxTokens === 384000)).toBe(true);
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.some((event) => event.type === 'compaction')).toBe(false);
    const errors = events.filter((event) => event.type === 'error');
    expect(errors).toHaveLength(0);
    const final = events
      .filter((event) => event.type === 'message_end')
      .map((event) => event.message as AssistantMessage)
      .filter((message) => message.role === 'assistant')
      .at(-1);
    expect(final?.stopReason).toBe('stop');
    expect(JSON.stringify(final?.content)).toContain('报告写到一半');
    expect(JSON.stringify(final?.content)).toContain('后面接着写完');

    const sessions = readdirSync(sessionsDir);
    expect(sessions).toHaveLength(1);
    expect(readFileSync(join(sessionsDir, sessions[0]), 'utf8')).toContain('后面接着写完');
  });
});

describe('空闲看门狗分档与续写保活', () => {
  it('续写段（attempt>0）的流事件也经保活回调报给看门狗', async () => {
    const keptAlive: number[] = [];
    const inner: StreamFn = () => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: assistantMessage('', 'length', 10) });
        stream.push({
          type: 'done',
          reason: 'length',
          message: assistantMessage('半截', 'length', 10),
        });
      });
      return stream;
    };
    const stream = await withLengthContinuation(inner, {
      onStreamEvent: () => keptAlive.push(1),
    })(model(), emptyContext(), {});
    const result = await collect(stream);

    expect(result.stopReason).toBe('length');
    // 每一段（首段 + 每次续写）的 start/done 两个事件都保活一次。
    expect(keptAlive.length).toBe(2 * (MAX_LENGTH_CONTINUATIONS + 1));
  });

  it('首包后放宽超时，超过首包前阈值也不误杀', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onIdle = vi.fn();
    // 先发一个 start（首包），之后一直不吐事件。
    const inner: StreamFn = () => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: assistantMessage('', 'stop') });
      });
      return stream;
    };
    await withIdleWatchdog(inner, {
      timeoutMs: 1_000,
      postFirstEventTimeoutMs: 3_000,
      onIdle,
    })(model(), emptyContext(), {});

    // 让首包落地并按首包后档重新计时。
    await vi.advanceTimersByTimeAsync(0);
    // 首包后 1.5 秒，小于首包后档：不中止。
    await vi.advanceTimersByTimeAsync(1_500);
    expect(onIdle).not.toHaveBeenCalled();
    // 首包后累计超过 3 秒，才中止。
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('首包前一个流事件都没到，仍按连接档 5 分钟中止', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onIdle = vi.fn();
    const inner: StreamFn = () => createAssistantMessageEventStream();
    await withIdleWatchdog(inner, { timeoutMs: 1_000, onIdle })(model(), emptyContext(), {});

    await vi.advanceTimersByTimeAsync(1_500);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });
});

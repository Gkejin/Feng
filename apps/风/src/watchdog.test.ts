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
  DEFAULT_POST_FIRST_EVENT_ALERT_MS,
  FIRST_EVENT_TIMEOUT_MS,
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
    // 内容事件（text_delta）才算首包：先发 start 和一个 text_delta，之后一直不吐事件。
    const inner: StreamFn = () => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: assistantMessage('', 'stop') });
        stream.push({
          type: 'text_delta',
          contentIndex: 0,
          delta: '开头',
          partial: assistantMessage('开头', 'stop'),
        });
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

  it('首个事件超时重发时回调 onRetry，带第几次重发；没超时不调', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onIdle = vi.fn();
    const onRetry = vi.fn();
    let calls = 0;
    const inner: StreamFn = () => {
      calls += 1;
      if (calls === 1) return createAssistantMessageEventStream();
      return streamOf(assistantMessage('重发成功', 'stop'));
    };
    const stream = await withIdleWatchdog(inner, { onIdle, onRetry })(model(), emptyContext(), {});
    await vi.advanceTimersByTimeAsync(0);
    expect(onRetry).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(FIRST_EVENT_TIMEOUT_MS);
    expect(calls).toBe(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledWith(1);
    await vi.advanceTimersByTimeAsync(0);
    await collect(stream);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('首个事件超时后中止这次请求、立刻重发同一请求，重发那次成功', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onIdle = vi.fn();
    const logs: string[] = [];
    let calls = 0;
    const inner: StreamFn = () => {
      calls += 1;
      // 第一次请求一个流事件都不给，等看门狗掐掉并重发；重发那次正常回话。
      if (calls === 1) return createAssistantMessageEventStream();
      return streamOf(assistantMessage('重发成功', 'stop'));
    };
    const stream = await withIdleWatchdog(inner, { onIdle, onLog: (line) => logs.push(line) })(
      model(),
      emptyContext(),
      {},
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    // 请求发出 FIRST_EVENT_TIMEOUT_MS 还没等到首个流事件：中止这次请求并重发。
    await vi.advanceTimersByTimeAsync(FIRST_EVENT_TIMEOUT_MS);
    expect(calls).toBe(2);
    expect(onIdle).not.toHaveBeenCalled();
    const logged = logs.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(logged).toEqual([{ type: 'retry', reason: 'first-event-timeout', attempt: 1 }]);
    await vi.advanceTimersByTimeAsync(0);
    const result = await collect(stream);
    expect(result.stopReason).toBe('stop');
    expect(JSON.stringify(result.content)).toContain('重发成功');
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('start 不算首个流事件：先回 start 再挂住，150 秒后仍中止并重发，重发那次成功', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onIdle = vi.fn();
    const logs: string[] = [];
    let calls = 0;
    const inner: StreamFn = () => {
      calls += 1;
      if (calls === 1) {
        // 网关先回 200 响应头（start）、上游一字不回：只有 start，没有内容事件。
        const stream = createAssistantMessageEventStream();
        queueMicrotask(() => {
          stream.push({ type: 'start', partial: assistantMessage('', 'stop') });
        });
        return stream;
      }
      return streamOf(assistantMessage('重发成功', 'stop'));
    };
    const stream = await withIdleWatchdog(inner, { onIdle, onLog: (line) => logs.push(line) })(
      model(),
      emptyContext(),
      {},
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    // start 只是响应头，不算首个流事件：150 秒一到仍中止这次请求并重发。
    await vi.advanceTimersByTimeAsync(FIRST_EVENT_TIMEOUT_MS);
    expect(calls).toBe(2);
    expect(onIdle).not.toHaveBeenCalled();
    const logged = logs.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(logged).toEqual([{ type: 'retry', reason: 'first-event-timeout', attempt: 1 }]);
    await vi.advanceTimersByTimeAsync(0);
    const result = await collect(stream);
    expect(result.stopReason).toBe('stop');
    expect(JSON.stringify(result.content)).toContain('重发成功');
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('收到内容事件（text_delta）才算首个流事件：之后挂住按首包后 15 分钟走，不重发', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onIdle = vi.fn();
    const logs: string[] = [];
    let calls = 0;
    const inner: StreamFn = () => {
      calls += 1;
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: assistantMessage('', 'stop') });
        stream.push({
          type: 'text_delta',
          contentIndex: 0,
          delta: '开头',
          partial: assistantMessage('开头', 'stop'),
        });
      });
      return stream;
    };
    await withIdleWatchdog(inner, { onIdle, onLog: (line) => logs.push(line) })(
      model(),
      emptyContext(),
      {},
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    // 首个流事件（text_delta）已到：150 秒档走完也不重发、不写日志。
    await vi.advanceTimersByTimeAsync(FIRST_EVENT_TIMEOUT_MS);
    expect(calls).toBe(1);
    expect(logs).toHaveLength(0);
    expect(onIdle).not.toHaveBeenCalled();
    // 首包后默认 15 分钟空闲才中止，仍不重发。
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000 - FIRST_EVENT_TIMEOUT_MS);
    expect(onIdle).toHaveBeenCalledTimes(1);
    expect(calls).toBe(1);
  });

  it('首个事件超时重发满 2 次后落回原空闲超时流程', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onIdle = vi.fn();
    const logs: string[] = [];
    let calls = 0;
    // 每一请求都一个流事件都不给，直到重发次数用尽。
    const inner: StreamFn = () => {
      calls += 1;
      return createAssistantMessageEventStream();
    };
    const stream = await withIdleWatchdog(inner, { onIdle, onLog: (line) => logs.push(line) })(
      model(),
      emptyContext(),
      {},
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(FIRST_EVENT_TIMEOUT_MS);
    expect(calls).toBe(2);
    expect(onIdle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(FIRST_EVENT_TIMEOUT_MS);
    expect(calls).toBe(3);
    expect(onIdle).not.toHaveBeenCalled();
    // 还差 1 毫秒到第 3 个超时点：还没触发。
    await vi.advanceTimersByTimeAsync(FIRST_EVENT_TIMEOUT_MS - 1);
    expect(onIdle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onIdle).toHaveBeenCalledTimes(1);
    expect(calls).toBe(3);
    const attempts = logs.map((line) => (JSON.parse(line) as { attempt: number }).attempt);
    expect(attempts).toEqual([1, 2]);
    const result = await collect(stream);
    expect(result.stopReason).toBe('aborted');
    expect(result.errorMessage).toBe('idle timeout');
  });

  it('收到首个流事件后首事件超时不再触发，只按原空闲超时走', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onIdle = vi.fn();
    const logs: string[] = [];
    let calls = 0;
    const inner: StreamFn = () => {
      calls += 1;
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: assistantMessage('', 'stop') });
        stream.push({
          type: 'text_delta',
          contentIndex: 0,
          delta: '开头',
          partial: assistantMessage('开头', 'stop'),
        });
      });
      return stream;
    };
    await withIdleWatchdog(inner, {
      // 后档比首事件档还长，好确认首事件档走过去也不重发。
      postFirstEventTimeoutMs: FIRST_EVENT_TIMEOUT_MS + 1_000,
      onIdle,
      onLog: (line) => logs.push(line),
    })(model(), emptyContext(), {});

    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    // 首事件 150 秒档已经走完，但首包已经来过：绝不重发、也不写日志。
    await vi.advanceTimersByTimeAsync(FIRST_EVENT_TIMEOUT_MS);
    expect(calls).toBe(1);
    expect(logs).toHaveLength(0);
    expect(onIdle).not.toHaveBeenCalled();
    // 后档空闲超时到点，按原流程 onIdle。
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onIdle).toHaveBeenCalledTimes(1);
    expect(calls).toBe(1);
  });
});

function isAbortedOrStopped(result: AssistantMessage): boolean {
  return result.stopReason === 'aborted' || result.stopReason === 'stop';
}

describe('看门狗原因上报与只报警挂起', () => {
  it('首包 150 秒无内容触发重发时 onAlert 带完整原因', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onIdle = vi.fn();
    const onAlert = vi.fn();
    let calls = 0;
    const inner: StreamFn = () => {
      calls += 1;
      if (calls === 1) return createAssistantMessageEventStream();
      return streamOf(assistantMessage('重发成功', 'stop'));
    };
    const stream = await withIdleWatchdog(inner, { onIdle, onAlert })(model(), emptyContext(), {});

    await vi.advanceTimersByTimeAsync(0);
    expect(onAlert).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(FIRST_EVENT_TIMEOUT_MS);
    expect(calls).toBe(2);
    expect(onAlert).toHaveBeenCalledTimes(1);
    const info = onAlert.mock.calls[0][0] as {
      kind: string;
      attempt: number;
      maxAttempts: number;
      elapsedMs: number;
      reason: string;
    };
    expect(info.kind).toBe('first_event_retry');
    expect(info.attempt).toBe(1);
    expect(info.maxAttempts).toBe(3);
    expect(info.elapsedMs).toBe(FIRST_EVENT_TIMEOUT_MS);
    expect(info.reason).toContain('首个内容事件');
    expect(info.reason).toContain('重发');
    await vi.advanceTimersByTimeAsync(0);
    await collect(stream);
    expect(onAlert).toHaveBeenCalledTimes(1);
  });

  it('重发次数用尽先 onAlert retries_exhausted 再回调 onIdle', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const events: string[] = [];
    const inner: StreamFn = () => createAssistantMessageEventStream();
    const stream = await withIdleWatchdog(inner, {
      onIdle: () => events.push('idle'),
      onAlert: (info) => events.push(info.kind),
    })(model(), emptyContext(), {});

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(FIRST_EVENT_TIMEOUT_MS * 3);
    expect(events).toEqual(['first_event_retry', 'first_event_retry', 'retries_exhausted', 'idle']);
    const result = await collect(stream);
    expect(result.stopReason).toBe('aborted');
  });

  it('首包后每满 postFirstEventAlertMs 无新事件触发一次 post_first_event_idle 报警，不再重发', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onIdle = vi.fn();
    const onAlert = vi.fn();
    let calls = 0;
    const inner: StreamFn = () => {
      calls += 1;
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: assistantMessage('', 'stop') });
        stream.push({
          type: 'text_delta',
          contentIndex: 0,
          delta: '开头',
          partial: assistantMessage('开头', 'stop'),
        });
      });
      return stream;
    };
    await withIdleWatchdog(inner, {
      postFirstEventTimeoutMs: 60 * 60 * 1000,
      postFirstEventAlertMs: 1_000,
      onIdle,
      onAlert,
    })(model(), emptyContext(), {});

    await vi.advanceTimersByTimeAsync(0);
    expect(onAlert).not.toHaveBeenCalled();
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onAlert).toHaveBeenCalledTimes(1);
    expect(onAlert.mock.calls[0][0]).toMatchObject({
      kind: 'post_first_event_idle',
      attempt: 1,
      maxAttempts: 3,
    });
    expect((onAlert.mock.calls[0][0] as { reason: string }).reason).toContain('首包后');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onAlert).toHaveBeenCalledTimes(2);
    expect(calls).toBe(1);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('默认 postFirstEventAlertMs 是 3 分钟', () => {
    expect(DEFAULT_POST_FIRST_EVENT_ALERT_MS).toBe(3 * 60_000);
  });

  it('alertOnlyOnIdle 只周期报警不中止，流恢复后结束', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onIdle = vi.fn();
    const onAlert = vi.fn();
    let pushDelta: ((d: string) => void) | undefined;
    let pushDone: (() => void) | undefined;
    const inner: StreamFn = () => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: assistantMessage('', 'stop') });
        stream.push({
          type: 'text_delta',
          contentIndex: 0,
          delta: '开头',
          partial: assistantMessage('开头', 'stop'),
        });
      });
      pushDelta = (d) =>
        stream.push({
          type: 'text_delta',
          contentIndex: 0,
          delta: d,
          partial: assistantMessage(d, 'stop'),
        });
      pushDone = () =>
        stream.push({ type: 'done', reason: 'stop', message: assistantMessage('收尾', 'stop') });
      return stream;
    };
    const stream = await withIdleWatchdog(inner, {
      alertOnlyOnIdle: true,
      postFirstEventAlertMs: 1_000,
      onIdle,
      onAlert,
    })(model(), emptyContext(), {});

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(3_000);
    // 3 次报警，一次中止都没有。
    expect(onAlert.mock.calls.map((c) => (c[0] as { kind: string }).kind)).toEqual([
      'post_first_event_idle',
      'post_first_event_idle',
      'post_first_event_idle',
    ]);
    expect(onIdle).not.toHaveBeenCalled();
    // 流恢复：再来事件并完成，不再报警、正常收尾。
    pushDelta?.('又写了一点');
    await vi.advanceTimersByTimeAsync(0);
    pushDone?.();
    const result = await collect(stream);
    expect(result.stopReason).toBe('stop');
    expect(JSON.stringify(result.content)).toContain('收尾');
    const before = onAlert.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onAlert).toHaveBeenCalledTimes(before);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('alertOnlyOnIdle 下外部 signal 中止会结束流、停止报警', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onIdle = vi.fn();
    const onAlert = vi.fn();
    let pushDone: (() => void) | undefined;
    const inner: StreamFn = () => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: assistantMessage('', 'stop') });
        stream.push({
          type: 'text_delta',
          contentIndex: 0,
          delta: '开头',
          partial: assistantMessage('开头', 'stop'),
        });
      });
      pushDone = () =>
        stream.push({ type: 'done', reason: 'stop', message: assistantMessage('收尾', 'stop') });
      return stream;
    };
    const controller = new AbortController();
    const stream = await withIdleWatchdog(inner, {
      alertOnlyOnIdle: true,
      postFirstEventAlertMs: 1_000,
      onIdle,
      onAlert,
    })(model(), emptyContext(), { signal: controller.signal });

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onAlert).toHaveBeenCalledTimes(2);
    controller.abort();
    pushDone?.();
    const result = await collect(stream);
    expect(isAbortedOrStopped(result)).toBe(true);
    expect(onIdle).not.toHaveBeenCalled();
    const before = onAlert.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onAlert).toHaveBeenCalledTimes(before);
  });

  it('alertOnlyOnIdle 下首包重发用尽后只周期报警不擅停，上游晚到后正常完成', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onIdle = vi.fn();
    const onAlert = vi.fn();
    let calls = 0;
    let lastAborted = false;
    let pushLateReply: (() => void) | undefined;
    const inner: StreamFn = (_m, _c, opts) => {
      calls += 1;
      const isLast = calls === 3;
      if (isLast) {
        opts?.signal?.addEventListener('abort', () => {
          lastAborted = true;
        });
      }
      const stream = createAssistantMessageEventStream();
      if (isLast) {
        pushLateReply = () => {
          stream.push({ type: 'start', partial: assistantMessage('', 'stop') });
          stream.push({
            type: 'text_delta',
            contentIndex: 0,
            delta: '排队后吐字',
            partial: assistantMessage('排队后吐字', 'stop'),
          });
          stream.push({
            type: 'done',
            reason: 'stop',
            message: assistantMessage('排队后吐字', 'stop'),
          });
        };
      }
      return stream;
    };

    const stream = await withIdleWatchdog(inner, {
      alertOnlyOnIdle: true,
      onIdle,
      onAlert,
    })(model(), emptyContext(), {});

    await vi.advanceTimersByTimeAsync(0);
    // 前两次重发换路由，第三次重发用尽后再满两个窗口：只周期报 retries_exhausted，不掐连接、不调 onIdle。
    await vi.advanceTimersByTimeAsync(FIRST_EVENT_TIMEOUT_MS * 4);
    expect(calls).toBe(3);
    expect(lastAborted).toBe(false);
    expect(onIdle).not.toHaveBeenCalled();
    expect(onAlert.mock.calls.map((c) => (c[0] as { kind: string }).kind)).toEqual([
      'first_event_retry',
      'first_event_retry',
      'retries_exhausted',
      'retries_exhausted',
    ]);
    expect((onAlert.mock.calls[2][0] as { reason: string }).reason).toContain('保持连接');

    // 上游随后终于吐字，流正常完成。
    await vi.advanceTimersByTimeAsync(10_000);
    pushLateReply?.();
    const result = await collect(stream);
    expect(result.stopReason).toBe('stop');
    expect(JSON.stringify(result.content)).toContain('排队后吐字');
    expect(onIdle).not.toHaveBeenCalled();
  });
});

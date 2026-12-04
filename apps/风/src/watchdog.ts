// 每次模型请求的空闲看门狗：连续 timeoutMs 毫秒没有收到任何流事件就中止本次请求。
// 同时在这里管两件跟请求额度有关的事：
// - 不按猜出来的窗口夹输出额度：窗口交给上游判，输出留一个下限；
// - 上游返回 length 截断时，带着半截正文自动续写，而不是把半截当收工、也不是按窗口压缩。
import {
  createAssistantMessageEventStream,
  normalizeContext,
  type AssistantMessage,
  type AssistantMessageEvent,
  type Message,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import type { AnyApiModel, StreamFn } from '@feng/agent-core';

export const DEFAULT_WATCHDOG_MS = 5 * 60 * 1000;

/** 首包前（连接级卡死，一个流事件都没到）的空闲超时：仍按 5 分钟中止。 */
export const DEFAULT_PRE_FIRST_EVENT_WATCHDOG_MS = DEFAULT_WATCHDOG_MS;

/** 首包后（已经连上、在想）的空闲超时：放宽，避免长思考被误杀成 idle timeout。 */
export const DEFAULT_POST_FIRST_EVENT_WATCHDOG_MS = 15 * 60 * 1000;

/** 单次请求的输出额度下限：上下文再满也不让额度被夹到只剩几百 token。 */
export const MIN_OUTPUT_TOKENS = 4096;

/** 同一条回复最多自动续写几次，防止上游一直回 length 时无限追加请求。 */
export const MAX_LENGTH_CONTINUATIONS = 3;

/** 续写时追加的用户消息：明确告诉模型接着写，不要从头重来。 */
export const LENGTH_CONTINUE_NUDGE =
  '上一条回复被输出上限截断，请从截断处接着写，不要重复已经写好的内容。';

/**
 * 请求用的模型定义：不写死窗口，也不按型号猜窗口。
 * contextWindow=0 让 pi 不再用「窗口 - 输入 - 余量」把 maxTokens 夹到几百；
 * 真到上游塞不下，由上游报超长，压缩只在那时兜底（见 cli.ts 的 overflow 分支）。
 */
export function normalizeRequestModel(model: AnyApiModel): AnyApiModel {
  return {
    ...model,
    contextWindow: 0,
    maxTokens: Math.max(model.maxTokens ?? 0, MIN_OUTPUT_TOKENS),
  };
}

function hasToolCall(message: AssistantMessage): boolean {
  return message.content.some((part) => part.type === 'toolCall');
}

function textBlocks(message: AssistantMessage): string[] {
  return message.content.flatMap((part) => (part.type === 'text' ? [part.text] : []));
}

/** 把多次 length 续写的片段并成一条完整回复：正文按段拼接，用量按最后那次的输入算。 */
function mergeSegments(segments: AssistantMessage[]): AssistantMessage {
  const last = segments[segments.length - 1];
  if (last === undefined) {
    // 没有可合并的片段：返回空回复占位（调用处保证至少有一段，此分支仅兜类型收窄）。
    return {
      role: 'assistant',
      content: [],
      api: 'openai-completions',
      provider: 'openai',
      model: '',
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp: Date.now(),
    };
  }
  const output = segments.reduce((sum, segment) => sum + (segment.usage?.output ?? 0), 0);
  return {
    ...last,
    content: segments.flatMap((segment) => segment.content),
    usage: {
      ...last.usage,
      output,
      totalTokens:
        (last.usage?.input ?? 0) +
        (last.usage?.cacheRead ?? 0) +
        (last.usage?.cacheWrite ?? 0) +
        output,
    },
  };
}

function errorResult(model: AnyApiModel, error: unknown): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'error',
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp: Date.now(),
  };
}

/** length 续写时给外层看门狗报「有流事件」的保活口子。 */
export interface LengthContinuationOptions {
  /** 每收到一个来源流事件就调用一次（含续写段 attempt>0 的事件），用于刷新空闲看门狗。 */
  onStreamEvent?: () => void;
}

/**
 * 包住 StreamFn：length 截断时自动续写。
 * 续写的请求把半截助手消息和一句「接着写」放进上下文；对上层仍是一条回复（一个 done），
 * 这样会话循环不会把半截当最终结果，也不会按窗口去压缩。
 * 续写段（attempt>0）的流事件不重复转发给上层，但会经 onStreamEvent 报给看门狗，
 * 免得续写期间被空闲看门狗误杀。
 */
export function withLengthContinuation(
  inner: StreamFn,
  options: LengthContinuationOptions = {},
): StreamFn {
  return (model, context, streamOptions) => {
    const requestModel = normalizeRequestModel(model);
    const proxy = createAssistantMessageEventStream();

    void (async () => {
      const segments: AssistantMessage[] = [];
      let nextContext: TranscriptContext = context;
      try {
        for (let attempt = 0; ; attempt += 1) {
          const source = await inner(requestModel, nextContext, streamOptions);
          let final: AssistantMessage | undefined;
          for await (const event of source as AsyncIterable<AssistantMessageEvent>) {
            options.onStreamEvent?.();
            if (event.type === 'done') {
              final = event.message;
              break;
            }
            if (event.type === 'error') {
              proxy.push(event);
              proxy.end(event.error);
              return;
            }
            // 续写那几次的 start/正文增量不重复转发；段末统一补一条增量。
            if (attempt === 0) proxy.push(event);
          }
          final ??= await source.result();
          segments.push(final);

          const canContinue =
            final.stopReason === 'length' &&
            !hasToolCall(final) &&
            attempt < MAX_LENGTH_CONTINUATIONS;
          if (!canContinue) {
            const merged = mergeSegments(segments);
            proxy.push({
              type: 'done',
              reason:
                merged.stopReason === 'stop' || merged.stopReason === 'toolUse'
                  ? merged.stopReason
                  : 'length',
              message: merged,
            });
            proxy.end(merged);
            return;
          }

          // 半截正文留在上下文里，下一请求看得见；追加的用户消息让它接着写。
          const nudge: Message = {
            role: 'user',
            content: [{ type: 'text', text: LENGTH_CONTINUE_NUDGE }],
            timestamp: Date.now(),
          };
          nextContext = normalizeContext({
            messages: [...context.messages, ...segments.map((s) => s as Message), nudge],
          });
          const soFar = segments.flatMap(textBlocks).join('');
          const added = textBlocks(final).join('');
          if (added.length > 0) {
            proxy.push({
              type: 'text_delta',
              contentIndex: 0,
              delta: added,
              partial: { ...final, content: [{ type: 'text', text: soFar }] },
            });
          }
        }
      } catch (error) {
        const result = errorResult(model, error);
        proxy.push({ type: 'error', reason: 'error', error: result });
        proxy.end(result);
      }
    })();

    return proxy;
  };
}

export interface WatchdogOptions {
  /** 首包前的空闲超时：连接级卡死（一个流事件都没到）就中止。 */
  timeoutMs?: number;
  /** 首包后的空闲超时：已经连上、在想，放宽到这个时长。 */
  postFirstEventTimeoutMs?: number;
  /** 空闲超时发生时调用。调用方在这里记 timeout 事件并执行 agent.abort()。 */
  onIdle: () => void;
  setTimeoutFn?: typeof globalThis.setTimeout;
  clearTimeoutFn?: typeof globalThis.clearTimeout;
}

function timeoutMessage(model: Parameters<StreamFn>[0]): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'aborted',
    errorMessage: 'idle timeout',
    timestamp: Date.now(),
  };
}

/** 包住 StreamFn：每个事件都刷新定时器，空闲就回调 onIdle 并结束这次流。 */
export function withIdleWatchdog(inner: StreamFn, options: WatchdogOptions): StreamFn {
  const preFirstEventMs = options.timeoutMs ?? DEFAULT_PRE_FIRST_EVENT_WATCHDOG_MS;
  const postFirstEventMs = options.postFirstEventTimeoutMs ?? DEFAULT_POST_FIRST_EVENT_WATCHDOG_MS;
  const setTimer = options.setTimeoutFn ?? globalThis.setTimeout;
  const clearTimer = options.clearTimeoutFn ?? globalThis.clearTimeout;

  return async (model, context, streamOptions) => {
    const proxy = createAssistantMessageEventStream();
    let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
    let timedOut = false;
    let finished = false;
    let sawFirstEvent = false;

    const arm = () => {
      if (timer !== undefined) clearTimer(timer);
      timer = setTimer(
        () => {
          timedOut = true;
          try {
            options.onIdle();
          } finally {
            // 流可能永远不吐事件；给代理一个错误事件让它正常收尾。
            if (!finished) {
              finished = true;
              proxy.push({ type: 'error', reason: 'aborted', error: timeoutMessage(model) });
            }
          }
        },
        sawFirstEvent ? postFirstEventMs : preFirstEventMs,
      );
    };

    // 续写段（attempt>0）的流事件不转发给上层，但经保活回调刷新看门狗。
    const continued = withLengthContinuation(inner, {
      onStreamEvent: () => {
        sawFirstEvent = true;
        arm();
      },
    });
    const source = await continued(model, context, streamOptions);

    const consume = async () => {
      arm();
      try {
        for await (const event of source as AsyncIterable<AssistantMessageEvent>) {
          if (timedOut) break;
          arm();
          if (!finished) proxy.push(event);
          if (event.type === 'done' || event.type === 'error') finished = true;
        }
        if (!timedOut && !finished) {
          finished = true;
          proxy.end(await source.result());
        }
      } catch (error) {
        if (!finished) {
          finished = true;
          const message = timeoutMessage(model);
          message.errorMessage = error instanceof Error ? error.message : String(error);
          message.stopReason = 'error';
          proxy.push({ type: 'error', reason: 'error', error: message });
        }
      } finally {
        if (timer !== undefined) clearTimer(timer);
      }
    };
    void consume();
    return proxy;
  };
}

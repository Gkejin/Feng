// 每次模型请求的空闲看门狗：连续 timeoutMs 毫秒没有收到任何流事件就中止本次请求。
// 首个内容流事件（只有响应头的 start 不算）一个都不来时，按连接在不在分两路：
// - 连响应头都没到（连接没建起来、报错断开）：5 分钟一到就中止这次请求、重发同一请求（路由组可能换上游）；
// - 已收到响应头（连接还在、上游排队）：接着等，满 5 分钟、10 分钟各报一次警，满 15 分钟才中止重问一次。
// 重问会把整段内容再发一遍、费额度，所以只留一次，再不行只报警不擅停；收到首个内容事件后照常计时，
// 断流也只报警、不自动重问，要重问由主会话经 retryNow 定夺。
// 同时在这里管两件跟请求额度有关的事：
// - 不按猜出来的窗口夹输出额度：窗口交给上游判，输出留一个下限；
// - 上游返回 length 截断时，带着半截正文自动续写，而不是把半截当收工、也不是按窗口压缩。
import {
  createAssistantMessageEventStream,
  normalizeContext,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  type Message,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import type { AnyApiModel, StreamFn } from '@feng/agent-core';

/**
 * 首个流事件超时里「连响应头都没到」那一档：5 分钟一到就中止这次请求并重发换路由。
 * 连都没连上多半是连接级卡死，接着等没意义；但已经收到响应头的那一档要接着等（见下面两条）。
 */
export const FIRST_EVENT_TIMEOUT_MS = 300_000;

/** 每次模型请求的空闲看门狗默认时长：按首个流事件超时 5 分钟算。 */
export const DEFAULT_WATCHDOG_MS = FIRST_EVENT_TIMEOUT_MS;

/**
 * 已收到响应头、只是上游还没吐内容时的报警节点：满 5 分钟报一次、满 10 分钟再报一次。
 * 调查里慢的那一家首包九成在 107 秒内、有的要十几分钟，5 分钟就掐掉重发只会白烧额度。
 */
export const FIRST_EVENT_CONNECTED_ALERT_MS = 5 * 60_000;

/** 已收到响应头时接着等的上限：满 15 分钟还没有内容事件才中止、重问一次。 */
export const FIRST_EVENT_CONNECTED_TIMEOUT_MS = 15 * 60_000;

/** 连接在时每满一个报警节点报一次「还在等」，报满两次（5、10 分钟）就到 15 分钟的重问点。 */
export const MAX_FIRST_EVENT_WAIT_ALERTS = 2;

/** 首个事件超时最多重问同一请求几次：只重问一次，再不行只报警（重问会把整段内容再发一遍、费额度）。 */
export const MAX_FIRST_EVENT_RETRIES = 1;

/** 首包前「连响应头都没到」的空闲超时：默认 5 分钟。 */
export const DEFAULT_PRE_FIRST_EVENT_WATCHDOG_MS = DEFAULT_WATCHDOG_MS;

/** 首包后（已经连上、在想）的空闲超时：放宽，避免长思考被误杀成 idle timeout。 */
export const DEFAULT_POST_FIRST_EVENT_WATCHDOG_MS = 15 * 60 * 1000;

/** 首包后只报警的默认周期：满 3 分钟没有新事件就报一次警，不中止请求。 */
export const DEFAULT_POST_FIRST_EVENT_ALERT_MS = 3 * 60_000;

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

/**
 * 半截回复里的工具调用只留「已经收完且参数是合法 JSON」的那些。
 * 没等到 toolcall_end 就断流的块，参数可能只写了一半；带进下一次请求会被上游拒，
 * 还会留下没有结果的工具调用。正文和已经写完的块照留。
 */
function withoutUnfinishedToolCalls(
  message: AssistantMessage,
  completed: ReadonlySet<number>,
): AssistantMessage {
  const unfinished = message.content.some(
    (part, index) =>
      part.type === 'toolCall' && (!completed.has(index) || part.argumentsError !== undefined),
  );
  if (!unfinished) return message;
  return {
    ...message,
    content: message.content.filter(
      (part, index) =>
        part.type !== 'toolCall' || (completed.has(index) && part.argumentsError === undefined),
    ),
  };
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
  /** 每收到一个来源流事件就调用一次（含续写段 attempt>0 的事件），用于刷新空闲看门狗；参数是事件类型。 */
  onStreamEvent?: (type: AssistantMessageEvent['type']) => void;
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
            options.onStreamEvent?.(event.type);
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

/** 报警的完整现场：给上级看为什么报、报的是哪一次尝试、已经等了多久。 */
export interface WatchdogAlertInfo {
  kind:
    | 'first_event_retry'
    /** 首包前连接还在、上游还没吐内容，满 5、10 分钟各报一次「还在等」。 */
    | 'first_event_waiting'
    | 'post_first_event_idle'
    | 'retries_exhausted'
    /** 主会话调 retryNow「立刻重问这一次」。 */
    | 'retry_now';
  attempt: number;
  maxAttempts: number;
  elapsedMs: number;
  reason: string;
}

/**
 * 看门狗的对外控制口：主会话定夺「只重问这一次」时用（接任务中心定夺的线另走 t2021）。
 */
export interface WatchdogControl {
  /**
   * 立刻重问这一次：中止当前这次请求。还没吐内容就原样重发同一请求、会话不停；
   * 已经吐了半截正文就把半截按 retry.ts「回复中途断了」（interrupted）那条路交回会话接着说完，
   * 不把新回复拼在半截后面。
   */
  retryNow: () => void;
}

export interface WatchdogOptions {
  /** 首包前连响应头都没到时的空闲超时：连接级卡死（一个流事件都没到、只有报错断开）就中止并重发，默认 5 分钟。 */
  timeoutMs?: number;
  /** 首包后的空闲超时：已经连上、在想，放宽到这个时长。 */
  postFirstEventTimeoutMs?: number;
  /** 空闲超时发生时调用。调用方在这里记 timeout 事件并执行 agent.abort()。 */
  onIdle: () => void;
  /** 首个事件超时重发时写一行重发记录（不传就不写）。 */
  onLog?: (line: string) => void;
  /** 首个事件超时、重发同一请求时调用，带第几次重发：调用方在这里报一次动静，上游慢不算失联。 */
  onRetry?: (attempt: number) => void;
  /**
   * 报警上报（不传就不报）。每种情形都带完整原因：
   * first_event_waiting（首包前连接还在、5/10 分钟各报一次还在等）、
   * first_event_retry（到点要重问一次）、post_first_event_idle（首包后周期性空闲，只报警不重问）、
   * retries_exhausted（重问次数用尽，只报警）、retry_now（主会话要立刻重问这一次）。
   */
  onAlert?: (info: WatchdogAlertInfo) => void;
  /** 每次请求开始时把这次请求的控制口交出来：主会话定夺时调 retryNow（不传就没有这个入口）。 */
  onControl?: (control: WatchdogControl) => void;
  /** 首包后每满这个时长没有新事件就报一次警，默认 3 分钟。 */
  postFirstEventAlertMs?: number;
  /**
   * 只报警不擅停：为 true 时首包前重发用尽与首包后空闲都只周期性报警，不再擅自按空闲超时中止任务、不回调 onIdle；
   * 只有外部 signal 中止或流自己恢复（done/error）才结束。默认 false 保持旧行为。
   */
  alertOnlyOnIdle?: boolean;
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

/**
 * 包住 StreamFn：每个事件都刷新定时器。首包前连响应头都没到就 5 分钟中止重发；已收到响应头就接着等，
 * 满 5、10 分钟各报警、满 15 分钟才重问一次，重问一次还不行只报警。首包后只报警、不自动重问；
 * 要重问由主会话经 onControl 给的 retryNow 定夺。空闲超时回调 onIdle 并结束这次流。
 */
export function withIdleWatchdog(inner: StreamFn, options: WatchdogOptions): StreamFn {
  const preFirstEventMs = options.timeoutMs ?? DEFAULT_PRE_FIRST_EVENT_WATCHDOG_MS;
  const postFirstEventMs = options.postFirstEventTimeoutMs ?? DEFAULT_POST_FIRST_EVENT_WATCHDOG_MS;
  const postFirstEventAlertMs = options.postFirstEventAlertMs ?? DEFAULT_POST_FIRST_EVENT_ALERT_MS;
  const alertOnlyOnIdle = options.alertOnlyOnIdle ?? false;
  const setTimer = options.setTimeoutFn ?? globalThis.setTimeout;
  const clearTimer = options.clearTimeoutFn ?? globalThis.clearTimeout;

  return (model, context, streamOptions) => {
    const proxy = createAssistantMessageEventStream();
    let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
    let finished = false;
    let sawFirstEvent = false;
    /** 已经收到响应头（start）：连接还在，首包前要接着等，别 5 分钟就掐掉重发。 */
    let sawResponseHeader = false;
    /** 这次尝试里已经报过几次「还在等」的警（5、10 分钟各一次）。 */
    let waitAlerts = 0;
    /** 最近一份流事件自带的半截快照：retryNow 改道时原样交回会话，不和新回复拼接。 */
    let lastPartial: AssistantMessage | undefined;
    /** 这一份回复里已经收到 toolcall_end 的工具调用位置：没收完的块断流时不能带走。 */
    const completedToolCalls = new Set<number>();
    let firstEventRetries = 0;
    let attemptId = 0;
    let attemptAbort: AbortController | undefined;
    let attemptStartedAt = 0;
    /** 首包后空闲起点：默认模式下到 postFirstEventMs 仍无事件就 onIdleTimeout。 */
    let postFirstEventAt = 0;
    const externalSignal = streamOptions?.signal;

    const alert = (kind: WatchdogAlertInfo['kind'], reason: string) => {
      options.onAlert?.({
        kind,
        attempt: Math.max(1, firstEventRetries + 1),
        maxAttempts: MAX_FIRST_EVENT_RETRIES + 1,
        elapsedMs: Date.now() - attemptStartedAt,
        reason,
      });
    };

    /** 首包前连接还在时下一个该醒的点：5 分钟、10 分钟各报一次警，之后是 15 分钟的重问点。 */
    const nextWaitDelay = (): number => {
      const elapsed = Date.now() - attemptStartedAt;
      if (waitAlerts < MAX_FIRST_EVENT_WAIT_ALERTS) {
        const nextAlertAt = (waitAlerts + 1) * FIRST_EVENT_CONNECTED_ALERT_MS;
        if (nextAlertAt <= FIRST_EVENT_CONNECTED_TIMEOUT_MS)
          return Math.max(1, nextAlertAt - elapsed);
      }
      return Math.max(1, FIRST_EVENT_CONNECTED_TIMEOUT_MS - elapsed);
    };

    /** 空闲超时（含重发次数用尽后的首个事件超时）：按原流程回调 onIdle 并给代理一个错误事件收尾。 */
    const onIdleTimeout = () => {
      try {
        options.onIdle();
      } finally {
        // 流可能永远不吐事件；给代理一个错误事件让它正常收尾。
        if (!finished) {
          finished = true;
          proxy.push({ type: 'error', reason: 'aborted', error: timeoutMessage(model) });
        }
        // 把挂着的请求掐掉，别让它在后台继续占着上游。
        attemptAbort?.abort();
      }
    };

    /**
     * 看门狗定时回调：
     * - 首包后：只按 alertMs 周期报警；alertOnlyOnIdle 下连空闲超时都不中止，其余情形到点按空闲超时收尾。
     * - 首包前连接还在（已收到响应头）：5、10 分钟各报警一次，满 15 分钟才中止重问一次。
     * - 首包前连响应头都没到：照旧到这个点就中止重发；重问次数用尽后只报警。
     */
    const onTimer = () => {
      if (sawFirstEvent) {
        // 首包后每满 alertMs 无新事件就报一次（与模式无关）。
        alert(
          'post_first_event_idle',
          `首包后已有 ${Date.now() - attemptStartedAt} 毫秒没有新的流事件${alertOnlyOnIdle ? '，仅报警、不中止请求' : ''}`,
        );
        if (!alertOnlyOnIdle && Date.now() - postFirstEventAt >= postFirstEventMs) {
          onIdleTimeout();
          return;
        }
        if (timer !== undefined) clearTimer(timer);
        const remainingIdleMs = Math.max(1, postFirstEventMs - (Date.now() - postFirstEventAt));
        timer = setTimer(
          onTimer,
          alertOnlyOnIdle
            ? postFirstEventAlertMs
            : Math.min(postFirstEventAlertMs, remainingIdleMs),
        );
        return;
      }
      if (sawResponseHeader) {
        const waited = Date.now() - attemptStartedAt;
        const nextAlertAt = (waitAlerts + 1) * FIRST_EVENT_CONNECTED_ALERT_MS;
        if (
          waitAlerts < MAX_FIRST_EVENT_WAIT_ALERTS &&
          waited >= nextAlertAt &&
          nextAlertAt <= FIRST_EVENT_CONNECTED_TIMEOUT_MS
        ) {
          // 连接还在、上游只是还没吐内容：报一次警接着等，不掐连接、不重发。
          waitAlerts += 1;
          alert(
            'first_event_waiting',
            `首个内容事件还没到（已等 ${waited} 毫秒，第 ${waitAlerts} 次报警），连接还在、接着等，满 ${FIRST_EVENT_CONNECTED_TIMEOUT_MS / 60_000} 分钟才重问一次`,
          );
          if (timer !== undefined) clearTimer(timer);
          timer = setTimer(onTimer, nextWaitDelay());
          return;
        }
        if (waited < FIRST_EVENT_CONNECTED_TIMEOUT_MS) {
          // 还没到 15 分钟的重问点：接着等。
          if (timer !== undefined) clearTimer(timer);
          timer = setTimer(onTimer, nextWaitDelay());
          return;
        }
      }
      if (firstEventRetries < MAX_FIRST_EVENT_RETRIES) {
        // 首个事件超时（连接级卡死，或连接在但上游一直不出内容）：中止这次请求、重发同一请求（路由组可能换上游）。
        const waited = Date.now() - attemptStartedAt;
        alert(
          'first_event_retry',
          sawResponseHeader
            ? `首个内容事件 ${waited} 毫秒内未到（连接一直在、上游只回了响应头），中止本次请求并重问（第 ${firstEventRetries + 1} 次）`
            : `首个内容事件 ${waited} 毫秒内未到（连接没建起来），中止本次请求并重发（第 ${firstEventRetries + 1} 次）`,
        );
        firstEventRetries += 1;
        options.onLog?.(
          JSON.stringify({
            type: 'retry',
            reason: 'first-event-timeout',
            attempt: firstEventRetries,
          }),
        );
        options.onRetry?.(firstEventRetries);
        attemptAbort?.abort();
        sawFirstEvent = false;
        sawResponseHeader = false;
        waitAlerts = 0;
        void startAttempt();
        return;
      }
      if (alertOnlyOnIdle) {
        // 接入上级时重发次数用尽也不擅自按空闲超时停掉整件任务，只周期上报预警、保持连接等待上级指令或上游回话。
        alert(
          'retries_exhausted',
          `首个内容事件重发 ${MAX_FIRST_EVENT_RETRIES} 次后仍未到（已等 ${Date.now() - attemptStartedAt} 毫秒），仅报警、保持连接等待上级定夺`,
        );
        if (timer !== undefined) clearTimer(timer);
        timer = setTimer(onTimer, preFirstEventMs);
        return;
      }
      // 重发次数用尽（无上级独立模式）：按现有空闲超时流程走。
      alert(
        'retries_exhausted',
        `首个内容事件重发 ${MAX_FIRST_EVENT_RETRIES} 次后仍未到，按 ${Date.now() - attemptStartedAt} 毫秒空闲超时收尾`,
      );
      onIdleTimeout();
    };

    const arm = () => {
      if (timer !== undefined) clearTimer(timer);
      if (sawFirstEvent) {
        postFirstEventAt = Date.now();
        // 首包后按报警周期计时；默认模式在 onTimer 里再判是否到了空闲超时。
        timer = setTimer(
          onTimer,
          alertOnlyOnIdle
            ? postFirstEventAlertMs
            : Math.min(postFirstEventAlertMs, postFirstEventMs),
        );
      } else if (sawResponseHeader) {
        // 首包前连接还在：按 5/10 分钟报警、15 分钟重问的节点接着等，别 5 分钟就掐掉。
        timer = setTimer(onTimer, nextWaitDelay());
      } else {
        timer = setTimer(onTimer, preFirstEventMs);
      }
    };

    const consume = async (
      source: AssistantMessageEventStream,
      id: number,
      onExternalAbort: () => void,
    ) => {
      arm();
      try {
        for await (const event of source) {
          if (id !== attemptId || finished) break;
          arm();
          if (!finished) proxy.push(event);
          // 记住最近一份半截快照：retryNow 中途改道时把已吐出的内容原样交回会话，不和新回复拼接。
          if ('partial' in event) lastPartial = event.partial;
          // 一条回复从头开始时清空：上一份没收完的块不能算进这一份。
          if (event.type === 'start') completedToolCalls.clear();
          if (event.type === 'toolcall_end') completedToolCalls.add(event.contentIndex);
          if (event.type === 'done' || event.type === 'error') finished = true;
        }
        if (id === attemptId && !finished) {
          finished = true;
          proxy.end(await source.result());
        }
      } catch (error) {
        // 被重发/中止判死的旧尝试抛出来的错不算失败，交给重发流程。
        if (id === attemptId && !finished) {
          finished = true;
          const message = timeoutMessage(model);
          message.errorMessage = error instanceof Error ? error.message : String(error);
          message.stopReason = 'error';
          proxy.push({ type: 'error', reason: 'error', error: message });
        }
      } finally {
        externalSignal?.removeEventListener('abort', onExternalAbort);
        if (id === attemptId && timer !== undefined) clearTimer(timer);
      }
    };

    const startAttempt = async () => {
      const id = ++attemptId;
      attemptStartedAt = Date.now();
      const controller = new AbortController();
      attemptAbort = controller;
      // 把上游（agent run）的中断信号串到这一次尝试上：外部中止照样能掐断请求，
      // 而首个事件超时只中止当前这一次，不影响整轮 run。
      const onExternalAbort = () => controller.abort();
      if (externalSignal !== undefined) {
        if (externalSignal.aborted) controller.abort();
        else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
      try {
        // 续写段（attempt>0）的流事件不转发给上层，但经保活回调刷新看门狗；只认当前尝试的。
        const continued = withLengthContinuation(inner, {
          onStreamEvent: (type) => {
            if (id === attemptId) {
              // start 只是响应头（网关先回 200、上游一字不回时只有它）：不算首个流事件，但说明连接还在，
              // 首包前要接着等（5、10 分钟各报警，15 分钟才重问一次）；内容事件（text/thinking/toolcall
              // 的 start/delta/end，done、error）才算首包，之后只按首包后的空闲看门狗走。
              if (type === 'start') sawResponseHeader = true;
              else sawFirstEvent = true;
              arm();
            }
          },
        });
        const source = await continued(model, context, {
          ...(streamOptions ?? {}),
          signal: controller.signal,
        });
        if (id !== attemptId || finished) {
          controller.abort();
          externalSignal?.removeEventListener('abort', onExternalAbort);
          return;
        }
        await consume(source, id, onExternalAbort);
      } catch (error) {
        externalSignal?.removeEventListener('abort', onExternalAbort);
        if (id === attemptId && !finished) {
          finished = true;
          const message = timeoutMessage(model);
          message.errorMessage = error instanceof Error ? error.message : String(error);
          message.stopReason = 'error';
          proxy.push({ type: 'error', reason: 'error', error: message });
        }
      }
    };

    /**
     * 主会话定夺「只重问这一次」时用（接任务中心定夺的线另走 t2021）：
     * - 还没吐内容：中止当前这次请求、原样重发同一请求，会话不停；
     * - 已经吐了半截正文：中止当前请求，这次流按 error 收尾、带上那半截，交给 retry.ts「回复中途断了」
     *   （interrupted）那条路催着接着说完；不把新回复拼在半截后面。
     */
    const retryNow = (): void => {
      if (finished) return;
      if (sawFirstEvent) {
        alert('retry_now', '已吐出的半截正文不拼接，这次流按回复中途断了收尾，交给会话接着说完');
        finished = true;
        // 先掐掉挂着的那次请求，别让它在后台继续占着上游额度。
        attemptAbort?.abort();
        if (timer !== undefined) clearTimer(timer);
        // 断流时还没收完的工具调用块参数可能只写了一半：交出去之前剔掉，正文和写完的块照留。
        const partial =
          lastPartial === undefined
            ? timeoutMessage(model)
            : withoutUnfinishedToolCalls(lastPartial, completedToolCalls);
        const message: AssistantMessage = {
          ...partial,
          stopReason: 'error',
          errorMessage: '立刻重问这一次：上游只吐了半截正文，按中途断了处理，由会话接着说完',
          timestamp: Date.now(),
        };
        proxy.push({ type: 'error', reason: 'error', error: message });
        proxy.end(message);
        return;
      }
      alert('retry_now', '中止本次请求并原样重发同一请求，会话不停');
      options.onLog?.(JSON.stringify({ type: 'retry', reason: 'retry-now' }));
      attemptAbort?.abort();
      sawFirstEvent = false;
      sawResponseHeader = false;
      waitAlerts = 0;
      void startAttempt();
    };

    options.onControl?.({ retryNow });
    void startAttempt();
    return proxy;
  };
}

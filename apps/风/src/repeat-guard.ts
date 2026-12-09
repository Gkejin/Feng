// 复读死循环检测：工具调用签名循环 + 正文 50 字符滑动块复读。
//
// 做法照 Gemini CLI 的 loopDetectionService 收口：
//   工具：工具名 + 参数对象按键排序后序列化，取 SHA-256；保留最近 25 个签名，检查周期 1–5 是否重复 5 轮；
//   正文：思考与正文连起来按 50 字符滑动，同块出现 10 次且最近 10 次平均间隔不超过 250 字符才算候选；
//         候选再逐字确认，并看相邻出现之间的 period 种类，超过 5 种就按「共享前缀的清单」放过；
//         代码块、表格行、列表项、标题、引用、分隔线都清空计数；每次工具调用也清空正文计数。
// 命中后第一步注入用户消息继续，第二步结束任务；风无人点选，不做让用户选那一步。
import { createHash } from 'node:crypto';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEvent,
} from '@earendil-works/pi-ai';
import type { AgentMessage, StreamFn } from '@feng/agent-core';

/** 中断消息 errorMessage 的前缀；上方靠它认出「这轮是复读被打断的」。 */
export const REPEAT_INTERRUPT_MARK = 'repeat-loop';

/** 第一次命中后追加的用户消息：确认进展，没进展就换做法或直接调工具。 */
export const REPEAT_NUDGE =
  '你好像在重复同样的动作或文字。先确认上一步有没有新进展；没有就换一种做法，或者直接调用工具往下做。';

/** 空回复 / 只有思考的回复的催促文案；最多追加 2 次。 */
export const EMPTY_FINAL_NUDGE = '请给出最终答复，或者立即调用工具';

/** 没写状态行时追加的用户消息：催它接着做或补交回，最多追加 2 次。 */
export const STATUS_LINE_NUDGE =
  '你最后一条没写『状态：…』。还没做完就直接调用工具接着做；做完了就只回交回，第一行写『状态：做完』或『状态：没做完：原因』。';

/** 每行是否在代码块里：围栏行按分隔算，围栏之间的内容算块内。 */
function codeBlockFlags(lines: readonly string[]): boolean[] {
  const flags: boolean[] = [];
  let inCodeBlock = false;
  for (const line of lines) {
    if (FENCE_PATTERN.test(line)) {
      flags.push(false);
      inCodeBlock = !inCodeBlock;
    } else {
      flags.push(inCodeBlock);
    }
  }
  return flags;
}

/** 每行里「」引号覆盖的字符区间；引号可以跨行，上一行没闭合的引号从这行行首接着算。 */
function quotedIntervals(lines: readonly string[]): [number, number][][] {
  const intervals: [number, number][][] = [];
  let open = false;
  for (const line of lines) {
    const spans: [number, number][] = [];
    let start: number = open ? 0 : -1;
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      if (char === '「' && start < 0) start = index + 1;
      else if (char === '」' && start >= 0) {
        spans.push([start, index]);
        start = -1;
      }
    }
    if (start >= 0) spans.push([start, line.length]);
    open = start >= 0;
    intervals.push(spans);
  }
  return intervals;
}

/** 这处位置在不在「」引号覆盖的区间里。 */
function quotedAt(spans: readonly [number, number][], index: number): boolean {
  return spans.some(([start, end]) => index >= start && index < end);
}

/**
 * 从一段回复正文里抽出状态行，没有就返回空串。
 * 行首可带空白、全角空格、#、*；status（不分大小写）视同「状态」；「状态」后可跟 * 再接冒号，
 * 状态写在行中间也认；同一条回话重写了状态按最后一句算。和 settleTask、派满风.cjs 的判断对齐。
 *
 * 2026-12-10 t1878：交回首行「**状态：做完**」，正文引用了 Marvis 回的「状态：没做完：原因 —— 卡住」，
 * 按末条重写状态判成了没做完、记了卡住。派满风只认另起一句的状态行、跳过代码块，这里照它的口径：
 * 回复第一句（去掉行首空白、#、*）就是状态行时以它为准；正文里写在「」引号、> 引用块、
 * 代码块里的「状态：」不算重写。
 */
export function extractStatusLine(reply: string): string {
  const lines = reply
    .split(/\r?\n/u)
    .map((line) => line.replace(/^([\s\u3000#*]*)status/iu, '$1状态'));
  const statusLinePattern = /^[\s\u3000#*]*状态\**[：:]/u;
  const inlinePattern = /状态\**[：:]\s*(?:没做完|未完成|做完|已完成|完成)/gu;
  const statusAt = (line: string): number => line.search(/状态\**[：:]/u);

  // 第一句就是状态行时以它为准：正文里引用的「状态：没做完」不能盖掉首行的「状态：做完」。
  const firstLine = lines.find((line) => line.trim() !== '');
  if (firstLine !== undefined && statusLinePattern.test(firstLine)) {
    return firstLine.slice(statusAt(firstLine)).trim().replace(/\*+$/u, '').trim();
  }

  const codeFlags = codeBlockFlags(lines);
  const quoteSpans = quotedIntervals(lines);
  // 代码块和 > 引用块里的整行不算重写；「」引文按每处匹配的位置单独判。
  const skipped = (index: number): boolean => {
    const line = lines[index] ?? '';
    return codeFlags[index] === true || QUOTE_PATTERN.test(line);
  };

  // 从末尾往前找最后一处状态行。
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (skipped(i)) continue;
    const line = lines[i] ?? '';
    if (!statusLinePattern.test(line)) continue;
    if (!quotedAt(quoteSpans[i] ?? [], statusAt(line))) {
      at = i;
      break;
    }
  }
  let statusLine = '';
  for (let i = lines.length - 1; i >= Math.max(at, 0); i -= 1) {
    if (skipped(i)) continue;
    const line = lines[i] ?? '';
    const matches = [...line.matchAll(inlinePattern)].filter(
      (match) => !quotedAt(quoteSpans[i] ?? [], match.index ?? 0),
    );
    const last = matches[matches.length - 1];
    if (last !== undefined) {
      statusLine = line.slice(last.index).trim().replace(/\*+$/u, '').trim();
      break;
    }
  }
  if (statusLine === '' && at >= 0) {
    const line = lines[at] ?? '';
    statusLine = line.slice(statusAt(line)).trim().replace(/\*+$/u, '').trim();
  }
  return statusLine;
}

/** 工具循环：保留最近 5 轮 × 最长 5 周期 = 25 个签名。 */
export const TOOL_HISTORY_LIMIT = 25;
export const TOOL_CALL_LOOP_THRESHOLD = 5;
export const TOOL_LOOP_MAX_PERIOD = 5;

/** 正文复读：50 字符块，10 次，最近 10 次平均间隔不超过 5 个块长。 */
export const CONTENT_CHUNK_SIZE = 50;
export const CONTENT_LOOP_THRESHOLD = 10;
export const MAX_CONTENT_INTERVAL = CONTENT_CHUNK_SIZE * 5;
export const MAX_CONTENT_HISTORY = 5000;

/** 日志与错误文案里用的检测类型。 */
export type RepeatDetection = '工具循环' | '正文复读';

/** 一次命中交上去的现场数据；日志和报告都按它写。 */
export interface RepeatHit {
  /** 检测类型，直接进日志的「检测类型」字段。 */
  detection: RepeatDetection;
  /** 内部类型：工具循环或正文复读。 */
  kind: 'tool-loop' | 'content-loop';
  /** 计数：工具循环是重复轮数，正文复读是同块出现次数。 */
  count: number;
  /** 工具名，或正文样本前 80 字。 */
  sample: string;
  /** 工具循环命中的周期长度。 */
  period?: number;
  /** 判定时已看的正文字符数。 */
  chars?: number;
  /** 一句话说清命中原因：重复的工具名或复读片段摘要 + 重复次数，随命中结果与 onRepeat 上报。 */
  reason?: string;
}

/** 命中阶梯：第一次继续，第二次按 stopMode 结束或只报警挂起。 */
export interface RepeatEscalation {
  hitNumber: number;
  action: 'continue' | 'stop' | 'alert';
}

/** 命中后的处置方式：stop 黑箱强停（旧默认）；alert_only 只报警挂起、交给上级决定。 */
export type RepeatStopMode = 'stop' | 'alert_only';

/**
 * 同一个任务里的命中计数；风不做「让用户选」。
 * stopMode 默认 stop 保持旧行为；alert_only 时第二次命中只回 alert，供上层挂起上报而不是强停。
 */
export function createRepeatEscalation(stopMode: RepeatStopMode = 'stop'): {
  handle: (hit: RepeatHit) => RepeatEscalation;
} {
  let hitNumber = 0;
  return {
    handle: (hit: RepeatHit): RepeatEscalation => {
      void hit;
      hitNumber += 1;
      if (hitNumber === 1) return { hitNumber, action: 'continue' };
      return { hitNumber, action: stopMode === 'alert_only' ? 'alert' : 'stop' };
    },
  };
}

/** 一条工具调用签名：工具名 + 规范化参数的 SHA-256。 */
export interface ToolCallSignature {
  name: string;
  signature: string;
}

/** 递归把对象键排好序，数组顺序保留。 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonicalize(record[key])]),
    );
  }
  return value;
}

/** 规范化参数 JSON：键排序后再序列化，键顺序不同但内容相同算同一签名。 */
export function canonicalArgsJson(args: unknown): string {
  return JSON.stringify(canonicalize(args) ?? null);
}

/** 工具调用签名：工具名 + 排序后的参数 JSON，取 SHA-256。 */
export function toolCallSignature(name: string, args: unknown): string {
  return createHash('sha256')
    .update(`${name}\u0000${canonicalArgsJson(args)}`)
    .digest('hex');
}

/**
 * 检查最近 1–5 个签名组成的周期有没有连续重复 5 轮。
 * 只保留最近 25 个签名，和 Gemini CLI 的 5 × 5 历史裁剪一致。
 */
export function detectToolLoop(history: readonly ToolCallSignature[]): RepeatHit | undefined {
  const recent = history.slice(-TOOL_HISTORY_LIMIT);
  for (let period = 1; period <= TOOL_LOOP_MAX_PERIOD; period += 1) {
    const required = period * TOOL_CALL_LOOP_THRESHOLD;
    if (recent.length < required) continue;
    const cycle = recent.slice(-period);
    let matched = true;
    for (let index = 0; index < required; index += 1) {
      const actual = recent[recent.length - required + index];
      if (actual?.signature !== cycle[index % period]?.signature) {
        matched = false;
        break;
      }
    }
    if (matched) {
      const toolName = cycle.at(-1)?.name ?? '';
      return {
        detection: '工具循环',
        kind: 'tool-loop',
        count: TOOL_CALL_LOOP_THRESHOLD,
        sample: toolName,
        period,
        reason: `工具「${toolName}」按周期 ${period} 连续重复 ${TOOL_CALL_LOOP_THRESHOLD} 轮`,
      };
    }
  }
  return undefined;
}

/** 跨请求保存工具签名；正文计数由流式守卫在工具调用时清空。 */
export class ToolLoopTracker {
  private history: ToolCallSignature[] = [];

  /** 记录一次工具调用，命中就返回现场。 */
  record(name: string, args: unknown): RepeatHit | undefined {
    this.history.push({ name, signature: toolCallSignature(name, args) });
    if (this.history.length > TOOL_HISTORY_LIMIT) {
      this.history = this.history.slice(-TOOL_HISTORY_LIMIT);
    }
    return detectToolLoop(this.history);
  }

  /** 从一条助手消息里取出全部 toolCall 块；一条消息里多个调用依次记录。 */
  recordFromMessage(message: AgentMessage | undefined): RepeatHit | undefined {
    if (message?.role !== 'assistant') return undefined;
    const content = (message as { content?: unknown }).content;
    if (!Array.isArray(content)) return undefined;
    let firstHit: RepeatHit | undefined;
    for (const part of content) {
      if (typeof part !== 'object' || part === null) continue;
      const call = part as { type?: unknown; name?: unknown; arguments?: unknown };
      if (call.type !== 'toolCall' || typeof call.name !== 'string') continue;
      firstHit = this.record(call.name, call.arguments ?? {}) ?? firstHit;
    }
    return firstHit;
  }
}

/** 代码块围栏；遇到就切换 inCodeBlock，并清空正文计数。 */
const FENCE_PATTERN = /^\s*(?:```|~~~)/;
/** Markdown 表格行或分隔行。 */
const TABLE_PATTERN = /^\s*\|.*\|\s*$/;
/** 列表项：符号列表或编号列表。 */
const LIST_PATTERN = /^\s*(?:[-*+]|\d{1,3}[.)])\s+/;
/** 标题、引用、分隔线。 */
const HEADING_PATTERN = /^\s*#{1,6}\s+/;
const QUOTE_PATTERN = /^\s*>\s?/;
const DIVIDER_PATTERN = /^[+\-_=*\u2500-\u257F]{3,}$/;

/** 这一类行不参与正文复读，并与前后正文隔开。 */
function isStructuralLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    TABLE_PATTERN.test(line) ||
    /^\s*[|+-]{3,}\s*$/.test(line) ||
    LIST_PATTERN.test(line) ||
    HEADING_PATTERN.test(line) ||
    QUOTE_PATTERN.test(line) ||
    DIVIDER_PATTERN.test(trimmed)
  );
}

/**
 * 把正文切成可检测的连续段：结构行与代码块作为分隔，段与段之间不共享滑动块。
 * 代码块内的内容直接丢弃；结构行自身也不检测。
 */
function contentSegments(text: string): string[] {
  const segments: string[] = [];
  let current = '';
  let inCodeBlock = false;
  const pushCurrent = () => {
    if (current.length > 0) segments.push(current);
    current = '';
  };

  for (const line of text.split(/\r?\n/)) {
    if (FENCE_PATTERN.test(line)) {
      pushCurrent();
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) continue;
    if (isStructuralLine(line)) {
      pushCurrent();
      continue;
    }
    current += `${line}\n`;
  }
  pushCurrent();
  return segments;
}

/** 少于 50 字符的片段不参与；同块出现满 10 次且最近 10 次平均间隔不超过 250 字符才算候选。 */
export function detectContentLoop(text: string): RepeatHit | undefined {
  for (const segment of contentSegments(text)) {
    if (segment.length < CONTENT_CHUNK_SIZE) continue;
    const positions = new Map<string, number[]>();
    for (let index = 0; index + CONTENT_CHUNK_SIZE <= segment.length; index += 1) {
      const chunk = segment.slice(index, index + CONTENT_CHUNK_SIZE);
      let seen = positions.get(chunk);
      if (!seen) {
        seen = [];
        positions.set(chunk, seen);
      }
      seen.push(index);
      if (seen.length < CONTENT_LOOP_THRESHOLD) continue;

      const recent = seen.slice(-CONTENT_LOOP_THRESHOLD);
      const average =
        ((recent[CONTENT_LOOP_THRESHOLD - 1] ?? 0) - (recent[0] ?? 0)) /
        (CONTENT_LOOP_THRESHOLD - 1);
      if (average > MAX_CONTENT_INTERVAL) continue;

      // hash 碰撞也会在这里被逐字比对挡掉；这里用原文做 key，仍然显式确认一次。
      if (!recent.every((at) => segment.slice(at, at + CONTENT_CHUNK_SIZE) === chunk)) continue;

      // period 是相邻两次出现之间的原文；种类超过 5 说明是「共享长前缀的不同清单项」。
      const periods = new Set<string>();
      for (let i = 0; i < recent.length - 1; i += 1) {
        periods.add(segment.slice(recent[i], recent[i + 1]));
      }
      if (periods.size > Math.floor(CONTENT_LOOP_THRESHOLD / 2)) continue;

      const sample = chunk.slice(0, 80);
      return {
        detection: '正文复读',
        kind: 'content-loop',
        count: seen.length,
        sample,
        chars: text.length,
        reason: `正文片段「${sample}」重复 ${seen.length} 次`,
      };
    }
  }
  return undefined;
}

/** 把一条助手消息里的思考和正文拼起来，用于收尾时复核「这轮是不是只写了复读」。 */
export function assistantBody(message: AgentMessage | undefined): string {
  if (message?.role !== 'assistant') return '';
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const part of content as unknown[]) {
    if (typeof part !== 'object' || part === null) continue;
    const record = part as Record<string, unknown>;
    if (record['type'] === 'thinking') parts.push(textField(record, 'thinking'));
    else if (record['type'] === 'text') parts.push(textField(record, 'text'));
  }
  return parts.join('\n');
}

function textField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : '';
}

/** 收尾复核：一条助手消息的思考加正文整体看一遍，用同一套判据。 */
export function repeatOfMessage(message: AgentMessage | undefined): RepeatHit | undefined {
  const body = assistantBody(message);
  return body.length > 0 ? detectContentLoop(body) : undefined;
}

/** 把命中情况写成一句人话，日志和出错原因共用；带上随命中上报的可读 reason。 */
export function describeHit(hit: RepeatHit): string {
  return `${hit.detection}：${hit.reason ?? `样本「${hit.sample}」，计数 ${hit.count}`}`;
}

/** 复读被打断时替代正常回复的助手消息：没有正文、没有工具调用，stopReason 是 error。 */
function interruptMessage(model: Parameters<StreamFn>[0], hit: RepeatHit): AssistantMessage {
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
    errorMessage: `${REPEAT_INTERRUPT_MARK}: ${describeHit(hit)}`,
    timestamp: Date.now(),
  };
}

function failureMessage(model: Parameters<StreamFn>[0], error: unknown): AssistantMessage {
  const message = interruptMessage(model, {
    detection: '正文复读',
    kind: 'content-loop',
    count: 0,
    sample: '',
    reason: '流式读取异常，未判定复读',
  });
  message.errorMessage = error instanceof Error ? error.message : String(error);
  return message;
}

/** 这条助手消息是不是被复读守卫打断的。 */
export function isRepeatInterrupt(message: AgentMessage | undefined): boolean {
  if (message?.role !== 'assistant') return false;
  const turn = message as { stopReason?: string; errorMessage?: string };
  return turn.stopReason === 'error' && (turn.errorMessage ?? '').startsWith(REPEAT_INTERRUPT_MARK);
}

export interface RepeatGuardSettings {
  /** 每攒够这么多字检查一次，避免每个 delta 都重算一遍。 */
  checkEveryChars: number;
  /** 流式正文历史上限，避免超长回复无界增长。 */
  maxBufferChars: number;
}

export const defaultRepeatGuardSettings: RepeatGuardSettings = {
  checkEveryChars: CONTENT_CHUNK_SIZE,
  maxBufferChars: MAX_CONTENT_HISTORY,
};

export interface RepeatGuardOptions {
  /** 正文复读命中时调用（带可读 reason）；工具循环由 cli 的 finishTurn 记录。 */
  onRepeat: (hit: RepeatHit) => void;
  settings?: RepeatGuardSettings;
  /**
   * 命中后的处置：默认 stop 走原来的 error 收尾；alert_only 只通过 onRepeat 上报、不黑箱强停，
   * 由上层挂起并按 reason 决定下一步。
   */
  stopMode?: RepeatStopMode;
}

/**
 * 包住 StreamFn：边收流边看思考与正文，正文命中就中断这次请求——
 * 给代理一个 error 事件收尾，并提前退出 for await 关掉上游流。
 * toolcall 事件会清空正文计数，避免把工具前后相似的文字串起来。
 */
export function withRepeatGuard(inner: StreamFn, options: RepeatGuardOptions): StreamFn {
  const settings = options.settings ?? defaultRepeatGuardSettings;

  return async (model, context, streamOptions) => {
    const source = await inner(model, context, streamOptions);
    const proxy = createAssistantMessageEventStream();
    let buffer = '';
    let sinceCheck = 0;
    let finished = false;
    let alertReported = false;
    const stopMode = options.stopMode ?? 'stop';

    const consume = async () => {
      try {
        for await (const event of source as AsyncIterable<AssistantMessageEvent>) {
          if (event.type === 'done' || event.type === 'error') {
            finished = true;
            proxy.push(event);
            break;
          }
          if (event.type === 'toolcall_start' || event.type === 'toolcall_end') {
            buffer = '';
            sinceCheck = 0;
          }
          proxy.push(event);
          if (event.type !== 'thinking_delta' && event.type !== 'text_delta') continue;

          buffer += event.delta;
          sinceCheck += event.delta.length;
          if (buffer.length > settings.maxBufferChars) {
            buffer = buffer.slice(-settings.maxBufferChars);
          }
          if (sinceCheck < settings.checkEveryChars) continue;
          sinceCheck = 0;

          const hit = detectContentLoop(buffer);
          if (!hit) continue;
          if (stopMode === 'alert_only') {
            // 只报警挂起：把原因交给上层，不推 error、不黑箱强停；同一条流只报一次。
            if (!alertReported) {
              alertReported = true;
              options.onRepeat(hit);
            }
            continue;
          }
          finished = true;
          options.onRepeat(hit);
          proxy.push({ type: 'error', reason: 'error', error: interruptMessage(model, hit) });
          return;
        }
        if (!finished) {
          finished = true;
          proxy.end(await source.result());
        }
      } catch (error) {
        if (!finished) {
          finished = true;
          proxy.push({ type: 'error', reason: 'error', error: failureMessage(model, error) });
        }
      }
    };
    void consume();
    return proxy;
  };
}

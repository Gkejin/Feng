// 会话统计：从 apps/风/sessions/*.jsonl 算每个会话发了多少次模型请求、回复里调了几个工具、
// 以及耗时分布。只读会话文件，不改会话、不发模型请求。库函数与命令行入口分开，便于单测。
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

/** 一次回复的耗时构成。所有时间都来自落盘的消息字段，单位毫秒。 */
export interface TimingStats {
  /** 助手消息（=模型请求）上 durationMs 之和；模型出这一步回复花的墙钟时间。 */
  modelMs: number;
  /** 有 durationMs 的助手消息条数；cli 里每条助手消息都有，为缺失字段时留个分母。 */
  modelSamples: number;
  /** 工具结果消息上 durationMs 之和；工具执行时间，和 modelMs 不重叠。 */
  toolMs: number;
  /** 有 durationMs 的工具结果条数。 */
  toolSamples: number;
  /** modelMs + toolMs：会话里所有模型调用与工具执行的已知耗时之和。 */
  totalMs: number;
}

/** 每次回复调了几个工具的直方图；键为工具个数（含 0），值为回复条数。 */
export type ToolsPerReply = Record<number, number>;

/** 单个会话的统计结果。 */
export interface SessionStats {
  /** 会话编号，即 jsonl 文件名去掉扩展名。 */
  sessionId: string;
  /** 会话文件路径。 */
  file: string;
  /** 文件大小（字节），快照时 stat 得到。 */
  bytes: number;
  /** 最后写入时间（毫秒时间戳）。 */
  mtimeMs: number;
  /** 助手消息条数 = 模型请求次数（每条助手消息都是一次模型回复）。 */
  requests: number;
  /** 用户消息条数。 */
  userMessages: number;
  /** 工具结果消息条数。 */
  toolResults: number;
  /** 助手消息里 toolCall 块的总个数。 */
  toolCalls: number;
  /** 每条助手消息调了几个工具的分布。 */
  toolsPerReply: ToolsPerReply;
  timing: TimingStats;
}

/** 多个会话的汇总。 */
export interface AggregateStats {
  sessions: number;
  requests: number;
  userMessages: number;
  toolResults: number;
  toolCalls: number;
  toolsPerReply: ToolsPerReply;
  timing: TimingStats;
  /** 每个会话的请求次数，便于复核逐行表。 */
  perSessionRequests: { sessionId: string; requests: number }[];
}

interface MessageLike {
  role?: unknown;
  content?: unknown;
  durationMs?: unknown;
}

/** 按行解析 jsonl；结尾被掐断的半行丢弃。额度统计模块共用。 */
export function parseLines(text: string): MessageLike[] {
  const lines = text.split('\n');
  const lastNonEmpty = lines.reduce((found, line, index) => (line.trim() ? index : found), -1);
  const messages: MessageLike[] = [];
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    try {
      messages.push(JSON.parse(line) as MessageLike);
    } catch (error) {
      // 与 session-store.readSession 一致：进程被杀可能把最后一行写了一半，只丢这一行。
      if (index !== lastNonEmpty) throw error;
    }
  });
  return messages;
}

function toolCallsIn(message: MessageLike): number {
  if (!Array.isArray(message.content)) return 0;
  return message.content.filter(
    (part) =>
      typeof part === 'object' && part !== null && (part as { type?: unknown }).type === 'toolCall',
  ).length;
}

/** 从单条 jsonl 内容算统计；file/sessionId/bytes/mtimeMs 由调用方填。 */
export function statsFromJsonl(
  text: string,
): Omit<SessionStats, 'file' | 'sessionId' | 'bytes' | 'mtimeMs'> {
  const messages = parseLines(text);
  const toolsPerReply: ToolsPerReply = {};
  const timing: TimingStats = {
    modelMs: 0,
    modelSamples: 0,
    toolMs: 0,
    toolSamples: 0,
    totalMs: 0,
  };
  let requests = 0;
  let userMessages = 0;
  let toolResults = 0;
  let toolCalls = 0;

  for (const message of messages) {
    if (message.role === 'assistant') {
      requests += 1;
      const n = toolCallsIn(message);
      toolCalls += n;
      toolsPerReply[n] = (toolsPerReply[n] ?? 0) + 1;
      if (typeof message.durationMs === 'number' && Number.isFinite(message.durationMs)) {
        timing.modelMs += message.durationMs;
        timing.modelSamples += 1;
      }
    } else if (message.role === 'user') {
      userMessages += 1;
    } else if (message.role === 'toolResult') {
      toolResults += 1;
      if (typeof message.durationMs === 'number' && Number.isFinite(message.durationMs)) {
        timing.toolMs += message.durationMs;
        timing.toolSamples += 1;
      }
    }
  }
  timing.totalMs = timing.modelMs + timing.toolMs;
  return {
    requests,
    userMessages,
    toolResults,
    toolCalls,
    toolsPerReply,
    timing,
  };
}

/** 统计单个会话文件。 */
export function statsForFile(file: string): SessionStats {
  const st = statSync(file);
  return {
    file,
    sessionId: basename(file, '.jsonl'),
    bytes: st.size,
    mtimeMs: st.mtimeMs,
    ...statsFromJsonl(readFileSync(file, 'utf8')),
  };
}

/** 把目录或 .jsonl 路径展开成会话文件列表（按文件名排序、去重）。 */
export function sessionFiles(inputs: string[]): string[] {
  const files: string[] = [];
  for (const input of inputs) {
    let st;
    try {
      st = statSync(input);
    } catch {
      throw new Error(`路径不存在: ${input}`);
    }
    if (st.isDirectory()) {
      for (const name of readdirSync(input)) {
        if (name.endsWith('.jsonl')) files.push(join(input, name));
      }
    } else if (input.endsWith('.jsonl')) {
      files.push(input);
    } else {
      throw new Error(`不是 .jsonl 文件或目录: ${input}`);
    }
  }
  return [...new Set(files)].sort((a, b) => basename(a).localeCompare(basename(b)));
}

/** 统计一个目录下全部 *.jsonl；传具体文件路径则只统计这些文件。 */
export function statsForPaths(inputs: string[]): SessionStats[] {
  return sessionFiles(inputs).map((file) => statsForFile(file));
}

function addHistogram(into: ToolsPerReply, from: ToolsPerReply): void {
  for (const [key, count] of Object.entries(from)) {
    const n = Number(key);
    into[n] = (into[n] ?? 0) + count;
  }
}

/** 汇总多个会话。 */
export function aggregate(sessions: SessionStats[]): AggregateStats {
  const toolsPerReply: ToolsPerReply = {};
  const timing: TimingStats = {
    modelMs: 0,
    modelSamples: 0,
    toolMs: 0,
    toolSamples: 0,
    totalMs: 0,
  };
  const totals = { requests: 0, userMessages: 0, toolResults: 0, toolCalls: 0 };
  for (const s of sessions) {
    totals.requests += s.requests;
    totals.userMessages += s.userMessages;
    totals.toolResults += s.toolResults;
    totals.toolCalls += s.toolCalls;
    addHistogram(toolsPerReply, s.toolsPerReply);
    timing.modelMs += s.timing.modelMs;
    timing.modelSamples += s.timing.modelSamples;
    timing.toolMs += s.timing.toolMs;
    timing.toolSamples += s.timing.toolSamples;
  }
  timing.totalMs = timing.modelMs + timing.toolMs;
  return {
    sessions: sessions.length,
    ...totals,
    toolsPerReply,
    timing,
    perSessionRequests: sessions.map((s) => ({ sessionId: s.sessionId, requests: s.requests })),
  };
}

function histogramLine(label: string, hist: ToolsPerReply, total: number): string {
  const buckets = Object.keys(hist)
    .map(Number)
    .sort((a, b) => a - b);
  const body = buckets.map((n) => `${n} 个: ${hist[n]} (${((hist[n] / total) * 100).toFixed(1)}%)`);
  const twoPlus = buckets.filter((n) => n >= 2).reduce((sum, n) => sum + hist[n], 0);
  body.push(`2+ 个: ${twoPlus} (${total ? ((twoPlus / total) * 100).toFixed(1) : '0.0'}%)`);
  return `${label}: ${body.join(', ')}`;
}

function duration(ms: number): string {
  const seconds = ms / 1000;
  const minutes = seconds / 60;
  if (minutes >= 1) return `${minutes.toFixed(1)} 分钟`;
  return `${seconds.toFixed(1)} 秒`;
}

/** 人读的报告：每个会话一行 + 汇总一行。 */
export function formatReport(sessions: SessionStats[], total: AggregateStats): string {
  const lines: string[] = [];
  lines.push('会话编号\t请求数\t用户消息\t工具结果\t工具调用\t工具/回复分布\t模型耗时\t工具耗时');
  for (const s of sessions) {
    const dist = Object.keys(s.toolsPerReply)
      .map(Number)
      .sort((a, b) => a - b)
      .map((n) => `${n}:${s.toolsPerReply[n]}`)
      .join(' ');
    lines.push(
      [
        s.sessionId,
        s.requests,
        s.userMessages,
        s.toolResults,
        s.toolCalls,
        dist,
        duration(s.timing.modelMs),
        duration(s.timing.toolMs),
      ].join('\t'),
    );
  }
  lines.push('');
  lines.push(
    `汇总\t${total.sessions} 个会话\t请求 ${total.requests}\t用户消息 ${total.userMessages}\t工具结果 ${total.toolResults}\t工具调用 ${total.toolCalls}`,
  );
  lines.push(`平均每会话请求: ${(total.requests / (total.sessions || 1)).toFixed(1)}`);
  lines.push(histogramLine('每次回复工具数', total.toolsPerReply, total.requests));
  lines.push(
    `耗时: 模型 ${duration(total.timing.modelMs)} (${total.timing.modelSamples} 条样本), 工具 ${duration(total.timing.toolMs)} (${total.timing.toolSamples} 条样本), 合计 ${duration(total.timing.totalMs)}`,
  );
  return lines.join('\n');
}

/** 机器读的 JSON 输出的结构。 */
export interface JsonReport {
  sessions: SessionStats[];
  total: AggregateStats;
}

/** 机器读的 JSON 输出。 */
export function formatJson(sessions: SessionStats[], total: AggregateStats): string {
  return `${JSON.stringify({ sessions, total } satisfies JsonReport, null, 2)}\n`;
}

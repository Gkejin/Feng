// 上下文压缩器：不主动判窗口触发。风只在两种上游明确信号下调用压缩器（见 cli.ts）：
// - 收到「上下文超长」类错误：压一次早期轮次再原样重发，同一轮最多一次，再失败就报原错误；
// - 收到 length 截断：压掉早期轮次后重试。
// 压缩请求本身、摘要提示词、保留最近轮次的做法照 pi 原版编程助手改写：
// badlogic/pi-mono → packages/coding-agent/src/core/compaction/compaction.ts（另见 docs/compaction.md）。
// 触发与否、阈值也不再由「上下文窗口」驱动；needsCompaction / compact 的 force 开关保留给调用方。
import { normalizeContext } from '@earendil-works/pi-ai';
import type { Usage } from '@earendil-works/pi-ai';
import type { AgentMessage, AnyApiModel, StreamFn } from '@feng/agent-core';
import { RUN_CODE_TOOL_NAME } from './ptc/types.ts';

export interface CompactionSettings {
  /** 模型上下文窗口。风不再拿它做主动触发，保留给调用方按需使用（设置里没配就按 0，不报错）。 */
  contextWindow: number;
  /** 留给单次输出与余量的 token（估算超过 contextWindow - reserveTokens 才压时的余量）。 */
  reserveTokens: number;
  /** 最近多少 token 的轮次原样保留。 */
  keepRecentTokens: number;
}

/** 给单次输出之外的余量（pi 用 16384；风按「单次最多输出 + 这个余量」算）。 */
export const COMPACTION_RESERVE_MARGIN = 4096;
export const DEFAULT_KEEP_RECENT_TOKENS = 20000;
export const MIN_KEEP_RECENT_TOKENS = 2000;

/**
 * reserveTokens 最多占窗口的一半，阈值也不低于窗口的四分之一。
 * 现场 设置.json 里「单次最多输出」写成 384000，比 200000 的窗口还大，reserveTokens 成了 388096，
 * 阈值 window - reserve 算出来是负的，判断「上下文没到阈值就不压」永远是假，于是每轮都压一次。
 * 这里是代码兜底，不去改设置.json 里的数字。
 */
export const MAX_RESERVE_RATIO = 0.5;
export const MIN_THRESHOLD_RATIO = 0.25;

/**
 * 压缩频率保护：同一个压缩器在 window 时间内压满次数就停手，并让调用方记一条警告。
 * 现场每秒都可能发一次请求，10 分钟压 5 次已经算异常；超了就不再压，避免阈值算错时无限压下去。
 */
export const MAX_COMPACTIONS_PER_WINDOW = 5;
export const COMPACTION_FREQUENCY_WINDOW_MS = 10 * 60 * 1000;
const TOOL_RESULT_MAX_CHARS = 2000;
const TOOL_ARGS_MAX_CHARS = 500;

export function defaultCompactionSettings(model: {
  contextWindow: number;
  maxTokens?: number;
}): CompactionSettings {
  const output = Math.max(0, model.maxTokens ?? 0);
  return {
    contextWindow: model.contextWindow,
    reserveTokens: output + COMPACTION_RESERVE_MARGIN,
    keepRecentTokens: DEFAULT_KEEP_RECENT_TOKENS,
  };
}

/**
 * 算出真正生效的触发阈值：reserveTokens 先削到窗口的一半以内，阈值再兜到窗口的四分之一以上。
 * 窗口没配（<= 0）时返回 Infinity，宁可一次都不压，也不按负阈值乱压。
 */
export function compactionThreshold(settings: CompactionSettings): number {
  const window = settings.contextWindow;
  if (!Number.isFinite(window) || window <= 0) return Number.POSITIVE_INFINITY;
  const maxReserve = Math.floor(window * MAX_RESERVE_RATIO);
  const minThreshold = Math.floor(window * MIN_THRESHOLD_RATIO);
  const reserve = Math.min(Math.max(0, settings.reserveTokens), maxReserve);
  return Math.max(window - reserve, minThreshold);
}

const CJK_RANGES: [number, number][] = [
  [0x3000, 0x303f],
  [0x3040, 0x30ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xf900, 0xfaff],
  [0xff00, 0xffef],
];

function isCjk(code: number): boolean {
  return CJK_RANGES.some(([start, end]) => code >= start && code <= end);
}

/**
 * 估算一段文字的 token：中日韩字符按 1 字符 1 token，其余按 4 字符 1 token。
 * pi 原版用 chars/4（面向英文），中文照搬会低估约四倍，压不下来，所以这里分开算。
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (const char of text) {
    if (isCjk(char.codePointAt(0) ?? 0)) cjk += 1;
  }
  return cjk + Math.ceil((text.length - cjk) / 4);
}

function contentOf(message: AgentMessage): unknown {
  return (message as { content?: unknown }).content;
}

/** 取消息里的正文（不含思考），用于序列化给摘要请求。 */
function textOf(message: AgentMessage, includeThinking = false): string {
  const content = contentOf(message);
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const raw of content as Record<string, unknown>[]) {
    if (raw['type'] === 'text' && typeof raw['text'] === 'string') parts.push(raw['text']);
    else if (raw['type'] === 'thinking' && includeThinking && typeof raw['thinking'] === 'string') {
      parts.push(raw['thinking']);
    }
  }
  return parts.join('\n');
}

function toolCallsOf(message: AgentMessage): Record<string, unknown>[] {
  const content = contentOf(message);
  if (!Array.isArray(content)) return [];
  return (content as Record<string, unknown>[]).filter((item) => item['type'] === 'toolCall');
}

export function estimateMessageTokens(message: AgentMessage): number {
  const content = contentOf(message);
  if (typeof content === 'string') return estimateTextTokens(content);
  if (!Array.isArray(content)) return 0;
  let total = 0;
  for (const raw of content as Record<string, unknown>[]) {
    if (typeof raw['text'] === 'string') total += estimateTextTokens(raw['text']);
    else if (typeof raw['thinking'] === 'string') total += estimateTextTokens(raw['thinking']);
    else if (raw['type'] === 'toolCall') {
      total += 16 + estimateTextTokens(JSON.stringify(raw['arguments'] ?? {}));
    } else if (raw['type'] === 'image') total += 1024;
  }
  return total;
}

/**
 * 这一次真要发出去的上下文有多大：逐条按内容估算，不看服务端回报的用量。
 * 用量记的是上一次请求的数，拿它判断要不要压等于用旧账算新账；压缩后保留的尾部还带着那条带旧用量的助手消息，
 * 重算 tokensAfter 会原样返回同一个数，日志里 tokensBefore === tokensAfter 就是这么来的。
 */
export function estimateContextSize(messages: AgentMessage[]): number {
  let total = 0;
  for (const message of messages) total += estimateMessageTokens(message);
  return total;
}

function usageTokens(usage: Usage | undefined): number {
  if (!usage) return 0;
  const total = usage.totalTokens ?? 0;
  if (total > 0) return total;
  return (
    (usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0)
  );
}

/**
 * 服务端为上一次请求实际计的输入量：input、cacheRead、cacheWrite 相加。
 * 不含 output（那条回复还没进下一次请求），也不认 totalTokens（有的网关把输出也算进去了）。
 */
export function contextUsageTokens(usage: Usage | undefined): number {
  if (!usage) return 0;
  return (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
}

export interface ContextMeasurement {
  /** 判断要不要压、写日志都用这个：本地估算与服务端回报取大的。 */
  tokens: number;
  /** 本地逐条估算出来的大小。 */
  estimated: number;
  /** 服务端回报的输入量加上其后新增消息的估算；0 表示没有可用回报。 */
  reported: number;
  /** 服务端回报的输入量本身（input + cacheRead + cacheWrite）。 */
  reportedUsage: number;
  /** 回报那条回复之后新增消息的估算。 */
  trailingTokens: number;
  /** 回报取自 messages 里的第几条；-1 表示没有。 */
  reportedAt: number;
}

/**
 * 量这一次真要发出去的上下文：本地估算与服务端回报取大的。
 * 回报只认 reportedFrom 之后最近一条带用量的助手消息，再加上它之后新增消息的估算。
 * 压缩以前的回报一律不算：那条数说的是压缩前的上下文，拿它判断只会次次都压（2026-11-19 那次「每轮都压」）。
 */
export function measureContextSize(messages: AgentMessage[], reportedFrom = 0): ContextMeasurement {
  const estimated = estimateContextSize(messages);
  const start = Math.max(0, Math.min(reportedFrom, messages.length));
  for (let i = messages.length - 1; i >= start; i--) {
    const message = messages[i];
    if (message?.role !== 'assistant') continue;
    const reportedUsage = contextUsageTokens(message.usage);
    if (reportedUsage <= 0) continue;
    let trailingTokens = 0;
    for (let j = i + 1; j < messages.length; j++) {
      const later = messages[j];
      if (later === undefined) continue;
      trailingTokens += estimateMessageTokens(later);
    }
    const reported = reportedUsage + trailingTokens;
    return {
      tokens: Math.max(estimated, reported),
      estimated,
      reported,
      reportedUsage,
      trailingTokens,
      reportedAt: i,
    };
  }
  return {
    tokens: estimated,
    estimated,
    reported: 0,
    reportedUsage: 0,
    trailingTokens: 0,
    reportedAt: -1,
  };
}

/**
 * 拿服务端用量估整段上下文：用最后一条带用量的助手消息报的 token 数加上其后新增消息的估算。
 * 只作参考，不用于触发压缩：用量是上一次请求的数，压缩后尾部那条助手消息还带着同一个数，
 * 用它算 tokensAfter 会得出跟 tokensBefore 一模一样的结果。判断与复算一律走 estimateContextSize。
 */
export function estimateContextTokens(messages: AgentMessage[]): {
  tokens: number;
  usageTokens: number;
  trailingTokens: number;
} {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role !== 'assistant') continue;
    const reported = usageTokens(message.usage);
    if (reported <= 0) continue;
    let trailing = 0;
    for (let j = i + 1; j < messages.length; j++) {
      const later = messages[j];
      if (later === undefined) continue;
      trailing += estimateMessageTokens(later);
    }
    return { tokens: reported + trailing, usageTokens: reported, trailingTokens: trailing };
  }
  let total = 0;
  for (const message of messages) total += estimateMessageTokens(message);
  return { tokens: total, usageTokens: 0, trailingTokens: total };
}

/** 一条消息能否作为压缩切点：不能落在工具结果上，否则请求会缺配对的工具调用。 */
function isCutCandidate(message: AgentMessage): boolean {
  return message.role !== 'toolResult';
}

/**
 * 从末尾往前累计，找到保留最近轮次的起点；起点不能是工具结果，
 * 若落到工具结果上就往前挪到它对应的助手消息。返回 0 表示没有可压缩的早期轮次。
 */
export function findCutPoint(messages: AgentMessage[], keepRecentTokens: number): number {
  let tokens = 0;
  let start = messages.length;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message === undefined) continue;
    tokens += estimateMessageTokens(message);
    if (tokens > keepRecentTokens) {
      start = i + 1;
      break;
    }
    start = i;
  }
  while (start > 0) {
    const candidate = messages[start];
    if (candidate === undefined || isCutCandidate(candidate)) break;
    start -= 1;
  }
  if (start >= messages.length) start = messages.length - 1;
  return start > 0 ? start : 0;
}

export interface FileOps {
  /** 改过或新建的文件（edit / write 工具调用里出现的路径，按出现顺序去重）。 */
  changed: string[];
  /** 读过的文件（read / ls）。 */
  read: string[];
}

/** 改文件类工具：换个内核或插件就叫另一个名字，这里一并认。 */
const WRITE_TOOLS = new Set(['edit', 'write', 'apply_patch', 'create', 'str_replace_editor']);
/** 读文件类工具。 */
const READ_TOOLS = new Set(['read', 'ls', 'cat', 'view', 'glob', 'grep', 'find']);
/** 路径参数在这几个键上，按工具不同而不同。 */
const PATH_KEYS = ['path', 'file_path', 'filePath', 'filename', 'file'];

function pathsInArgs(args: Record<string, unknown>): string[] {
  const found: string[] = [];
  for (const key of PATH_KEYS) {
    const value = args[key];
    if (typeof value !== 'string') continue;
    const path = value.trim();
    if (path.length > 0 && !found.includes(path)) found.push(path);
  }
  return found;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 从工具调用里抽出碰过的文件路径，摘要里即便模型漏写也能兜住文件清单。 */
export function collectFileOps(messages: AgentMessage[]): FileOps {
  const changed: string[] = [];
  const read: string[] = [];
  const push = (list: string[], path: string) => {
    if (!list.includes(path)) list.push(path);
  };
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const call of toolCallsOf(message)) {
      const name = (typeof call['name'] === 'string' ? call['name'] : '').toLowerCase();
      const target = WRITE_TOOLS.has(name) ? changed : READ_TOOLS.has(name) ? read : undefined;
      if (!target) continue;
      const args = (call['arguments'] ?? {}) as Record<string, unknown>;
      for (const path of pathsInArgs(args)) push(target, path);
    }
  }
  // ptc 模式的文件读写发生在 run_code 的子调用里，工具调用参数里只有代码；
  // 子调用记录留在 run_code 结果的 details 中，压缩时要从这里接着抽文件清单。
  for (const message of messages) {
    if (message.role !== 'toolResult') continue;
    const rawName: unknown = (message as { toolName?: unknown }).toolName;
    if (rawName !== RUN_CODE_TOOL_NAME) continue;
    const details: unknown = (message as { details?: unknown }).details;
    if (!isRecord(details) || !Array.isArray(details['subcallEvents'])) continue;
    for (const raw of details['subcallEvents']) {
      if (!isRecord(raw) || typeof raw['tool'] !== 'string') continue;
      const name = raw['tool'].toLowerCase();
      const target = WRITE_TOOLS.has(name) ? changed : READ_TOOLS.has(name) ? read : undefined;
      if (!target || !Array.isArray(raw['paths'])) continue;
      for (const path of raw['paths']) {
        if (typeof path === 'string' && path.trim().length > 0) push(target, path.trim());
      }
    }
  }
  return { changed, read };
}

/**
 * 上一份摘要里已经列过的文件要接着往下传：压缩是一层层叠加的，
 * 不继承的话第二次压缩就把第一次的文件清单丢了，压到后面 files 只剩本次新增的几个甚至为空。
 * 摘要里「已改或新建」与「读过」两段分开列，继承时也按标题分开收：
 * 只读过的文件不能混进 changed，不然层层压缩后摘要会把它标成改过，误导下一轮的模型。
 */
export function inheritFileOps(summaryText: string): FileOps {
  const changed: string[] = [];
  const read: string[] = [];
  let section: 'changed' | 'read' | null = null;
  for (const line of summaryText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('- ')) {
      // 标题行认段落：摘要正文的「## 已改或新建的文件」和附加清单的
      // 「摘要附带的文件清单（改过或新建）：」「读过的文件：」都认；
      // 无关标题清空段落，正文说明句沿用上一段。
      const isHeading = trimmed.startsWith('#') || /[：:]$/.test(trimmed);
      if (isHeading) {
        section =
          trimmed.includes('改过或新建') ||
          trimmed.includes('已改或新建') ||
          trimmed.includes('改过的文件')
            ? 'changed'
            : trimmed.includes('读过')
              ? 'read'
              : null;
      }
      continue;
    }
    if (section === null) continue;
    // 摘要里的条目可能带「（新建）」「（修改）」之类的后缀，去掉再当路径用。
    const value = trimmed
      .slice(2)
      .replace(/（[^）]*）\s*$/, '')
      .trim();
    if (value.length === 0 || !/[/\\]/.test(value)) continue;
    const target = section === 'changed' ? changed : read;
    if (!target.includes(value)) target.push(value);
  }
  return { changed, read };
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…（已截断）`;
}

/** 把消息序列化成给摘要请求看的纯文本，工具结果截断，省掉思考。 */
export function serializeConversation(messages: AgentMessage[]): string {
  const lines: string[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      lines.push(`[用户] ${textOf(message)}`);
    } else if (message.role === 'assistant') {
      const text = textOf(message).trim();
      lines.push(`[助手] ${text.length > 0 ? text : '（无正文）'}`);
      for (const call of toolCallsOf(message)) {
        const args =
          typeof call['arguments'] === 'undefined' ? '{}' : JSON.stringify(call['arguments']);
        lines.push(`  → 调用 ${String(call['name'])} ${truncate(args, TOOL_ARGS_MAX_CHARS)}`);
      }
    } else if (message.role === 'toolResult') {
      const rawName: unknown = (message as { toolName?: unknown }).toolName;
      const name = typeof rawName === 'string' && rawName.length > 0 ? rawName : '工具';
      const failed = (message as { isError?: unknown }).isError === true;
      lines.push(
        `[工具结果 ${name}${failed ? ' 失败' : ''}] ${truncate(textOf(message), TOOL_RESULT_MAX_CHARS)}`,
      );
      if (name === RUN_CODE_TOOL_NAME) {
        const details: unknown = (message as { details?: unknown }).details;
        if (isRecord(details) && Array.isArray(details['subcallEvents'])) {
          const tools = details['subcallEvents']
            .map((event) =>
              isRecord(event) && typeof event['tool'] === 'string' ? event['tool'] : '',
            )
            .filter((tool) => tool.length > 0);
          if (tools.length > 0) lines.push(`  ↳ 子调用：${tools.join(', ')}`);
        }
      }
    } else if (message.role === 'system') {
      continue;
    }
  }
  return lines.join('\n');
}

// 摘要系统提示词照 pi 的 SUMMARIZATION_SYSTEM_PROMPT 改写：只出摘要，不续写任务。
export const SUMMARIZATION_SYSTEM_PROMPT = [
  '你是上下文压缩器。把给你的旧对话压成一份交接摘要，供同一个助手接着干活。',
  '只输出摘要正文，不要续写任务，不要调用工具，不要寒暄，不要解释你在做什么。',
  '文件路径、函数名、命令、报错原文、数字要逐字保留，不要改写或省略。',
].join('\n');

/** 摘要提示词按 pi 的 SUMMARIZATION_PROMPT 结构化模板改写，章节对齐风的验收要求。 */
export const SUMMARIZATION_PROMPT = [
  '请把下面这段较早的对话压成一份摘要。摘要用来接着干这件活，漏掉任何一项都会让后续工作返工。',
  '',
  '必须写清这些内容，缺的写「无」：',
  '1. 任务目标：用户最初要求做什么，做到什么程度算完成。',
  '2. 已改或新建的文件：绝对路径，逐个注明是新建、修改还是删除，以及改了什么。',
  '3. 做过的决定：选了哪种做法、为什么，被否掉的方案也写上。',
  '4. 未完成的事：还没做完的步骤、下一步该动哪里。',
  '5. 最近一次报错：报错原文、涉及的文件与行号、是否已修好。',
  '6. 关键约束：不许动的东西、必须遵守的限制、环境要点。',
  '',
  '输出格式：',
  '## 目标',
  '## 已改或新建的文件',
  '## 做过的决定',
  '## 未完成的事',
  '## 最近一次报错',
  '## 关键约束',
  '',
  '对话：',
  '<conversation>',
].join('\n');

function buildSummaryRequest(transcript: string): string {
  return `${SUMMARIZATION_PROMPT}\n${transcript}\n</conversation>\n\n只输出摘要正文，从「## 目标」开始。`;
}

export interface CompactionOutcome {
  messages: AgentMessage[];
  summary: string;
  tokensBefore: number;
  tokensAfter: number;
  /** 压缩前的本地估算，与 tokensReported 一起落日志，事后看得出是哪一头触发的。 */
  tokensEstimated: number;
  /** 压缩前服务端回报的输入量（含其后新增消息的估算）；0 表示没有可用回报。 */
  tokensReported: number;
  summarizedMessages: number;
  keptMessages: number;
  files: FileOps;
}

export interface CompactOptions {
  /** 不管阈值，直接压（用于空正文 length 的重试）。 */
  force?: boolean;
  /** 重试次数越大压得越狠：1 保留一半，2 保留四分之一。 */
  aggressive?: number;
  signal?: AbortSignal;
}

export interface Compactor {
  settings: CompactionSettings;
  /** 只按内容估算，用于复算 token。 */
  estimate(messages: AgentMessage[]): number;
  /** 估算与服务端回报取大的，判断要不要压用它。 */
  measure(messages: AgentMessage[]): ContextMeasurement;
  needsCompaction(messages: AgentMessage[]): boolean;
  compact(messages: AgentMessage[], options?: CompactOptions): Promise<CompactionOutcome | null>;
}

export interface CompactorDeps {
  model: AnyApiModel;
  streamFn: StreamFn;
  settings?: CompactionSettings;
  getApiKey?: () => string | undefined;
  /** 频率保护或压完没变小时回调一次，由调用方写进日志。 */
  onWarning?: (warning: CompactionWarning) => void;
}

export interface CompactionWarning {
  /** too-frequent：短时间内压太多次；no-shrink：压完上下文没变小，这次压缩不采用。 */
  reason: 'too-frequent' | 'no-shrink';
  message: string;
  /** 统计窗口内已经压了几次，no-shrink 时是 0。 */
  compactions: number;
  /** 频率保护的统计窗口（毫秒），no-shrink 时是 0。 */
  windowMs: number;
}

function summaryMessageText(summary: string, files: FileOps): string {
  const lines = [
    '[上下文摘要] 较早的对话已压缩，摘要如下；最近几轮原始消息仍在后面。',
    '',
    summary.trim(),
  ];
  if (files.changed.length > 0) {
    lines.push('', '摘要附带的文件清单（改过或新建）：');
    for (const path of files.changed) lines.push(`- ${path}`);
  }
  if (files.read.length > 0) {
    lines.push('', '读过的文件：');
    for (const path of files.read) lines.push(`- ${path}`);
  }
  return lines.join('\n');
}

/** 建一个压缩器：估算、判断要不要压、真去压。 */
export function createCompactor(deps: CompactorDeps): Compactor {
  const settings = deps.settings ?? defaultCompactionSettings(deps.model);
  // 阈值不再是 window - reserve 的裸算：reserve 配过头（现场 388096 > 窗口 200000）会算出负数，等于每轮必压。
  const threshold = compactionThreshold(settings);

  // 压缩边界：只认最近一次压缩之后那条回复的回报，压缩以前的回报一律不算。
  let boundaryIndex = 0;
  let boundaryLast: AgentMessage | undefined;
  const reportedFrom = (messages: AgentMessage[]): number => {
    if (boundaryLast === undefined) return 0;
    if (boundaryIndex <= 0 || boundaryIndex > messages.length) return 0;
    // 快照是浅拷贝，对象不变：压缩后尾巴上那条还在原位，才说明这份历史还带着那次压缩的结果。
    return messages[boundaryIndex - 1] === boundaryLast ? boundaryIndex : 0;
  };
  // 触发看这一次真要发出去的上下文大小：本地估算与服务端回报取大的。
  const measure = (messages: AgentMessage[]): ContextMeasurement =>
    measureContextSize(messages, reportedFrom(messages));

  /** 只按内容估算，用于复算压缩后的大小与落日志。 */
  const estimate = (messages: AgentMessage[]): number => estimateContextSize(messages);

  const needsCompaction = (messages: AgentMessage[]): boolean =>
    measure(messages).tokens >= threshold;

  let lastSignature = '';
  /** 最近几次压缩的时间点，给频率保护算窗口。 */
  const compactionTimes: number[] = [];
  let lastWarningAt = 0;

  /** 短时间内压太多次就停手，警告只在同一窗口里记一次，免得把日志刷满。 */
  const tooFrequent = (): boolean => {
    const now = Date.now();
    const cutoff = now - COMPACTION_FREQUENCY_WINDOW_MS;
    while (
      compactionTimes.length > 0 &&
      compactionTimes[0] !== undefined &&
      compactionTimes[0] <= cutoff
    )
      compactionTimes.shift();
    if (compactionTimes.length < MAX_COMPACTIONS_PER_WINDOW) return false;
    if (now - lastWarningAt >= COMPACTION_FREQUENCY_WINDOW_MS) {
      lastWarningAt = now;
      deps.onWarning?.({
        reason: 'too-frequent',
        message: `${Math.round(COMPACTION_FREQUENCY_WINDOW_MS / 60000)} 分钟内已压缩 ${compactionTimes.length} 次，次数异常，先停止压缩`,
        compactions: compactionTimes.length,
        windowMs: COMPACTION_FREQUENCY_WINDOW_MS,
      });
    }
    return true;
  };

  const compact = async (
    messages: AgentMessage[],
    options: CompactOptions = {},
  ): Promise<CompactionOutcome | null> => {
    // 判断要不要压：本地估算与服务端回报取大的，服务端那边真塞满了就压，不靠估算硬撑。
    const before = measure(messages);
    const tokensBefore = before.tokens;
    if (!options.force) {
      // 没到阈值就不压。
      if (tokensBefore < threshold) return null;
      // 压得太密就停手；force（length 后重试）不受这条限制，那条路自己有次数上限。
      if (tooFrequent()) return null;
    }

    const signature = `${messages.length}:${String(messages.at(-1)?.timestamp ?? '')}:${tokensBefore}`;
    if (options.force !== true && signature === lastSignature) return null;

    const systemMessages = messages.filter((message) => message.role === 'system');
    const convertible = messages.filter((message) => message.role !== 'system');
    const aggressive = Math.max(0, options.aggressive ?? 0);
    const keepRecentTokens = Math.max(
      MIN_KEEP_RECENT_TOKENS,
      Math.round(settings.keepRecentTokens / 2 ** aggressive),
    );
    const cut = findCutPoint(convertible, keepRecentTokens);
    if (cut <= 0) return null;

    const toSummarize = convertible.slice(0, cut);
    const toKeep = convertible.slice(cut);
    // 文件清单从整段会话的工具调用里抽：只压 1 条消息时也不会是空的。
    const files = collectFileOps(messages);
    // 再叠加上一份摘要里列过的文件，免得一层层压缩把早期改过的文件丢掉；
    // 按标题分开收：只读过的不能混进 changed，否则下次摘要会把它标成改过。
    const priorText = convertible
      .filter((message) => message.role === 'user')
      .map((message) => textOf(message))
      .join('\n');
    const inherited = inheritFileOps(priorText);
    for (const path of inherited.changed) {
      if (!files.changed.includes(path)) files.changed.push(path);
    }
    for (const path of inherited.read) {
      if (!files.read.includes(path) && !files.changed.includes(path)) files.read.push(path);
    }

    const prompt: AgentMessage = {
      role: 'user',
      content: [{ type: 'text', text: buildSummaryRequest(serializeConversation(toSummarize)) }],
      timestamp: Date.now(),
    };
    const context = normalizeContext({
      systemPrompt: SUMMARIZATION_SYSTEM_PROMPT,
      messages: [prompt],
    });
    const apiKey = deps.getApiKey?.();
    const stream = await deps.streamFn(deps.model, context, {
      ...(apiKey ? { apiKey } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const result = await stream.result();

    if (result.stopReason === 'length') {
      throw new Error('摘要本身被输出上限截断，没有得到完整摘要');
    }
    if (result.stopReason === 'error' || result.stopReason === 'aborted') {
      throw new Error(`摘要请求失败：${result.errorMessage ?? result.stopReason}`);
    }
    const summary = textOf(result).trim();
    if (summary.length === 0) {
      throw new Error('摘要请求返回空正文');
    }

    const compacted: AgentMessage[] = [
      ...systemMessages,
      {
        role: 'user',
        content: [{ type: 'text', text: summaryMessageText(summary, files) }],
        timestamp: Date.now(),
      },
      ...toKeep,
    ];

    // 压完重新按内容估算一遍，记真实大小；不再沿用保留尾部里那条助手消息带回来的旧用量。
    // 被压掉的 toSummarize 不在返回值里另存一份：会话写入器整份重写前会把它写进
    // 同会话的 <会话号>.archive.jsonl（只追加），全文查询走 session-store.searchArchive。
    const tokensAfter = estimate(compacted);
    if (!options.force && tokensAfter >= tokensBefore) {
      // 摘要加保留的尾部比原来还大，这次压缩白花一次请求，不采用。
      deps.onWarning?.({
        reason: 'no-shrink',
        message: `压缩前后上下文没变小（${tokensBefore} → ${tokensAfter}），这次压缩不采用`,
        compactions: 0,
        windowMs: 0,
      });
      return null;
    }
    compactionTimes.push(Date.now());
    lastSignature = `${compacted.length}:${String(compacted.at(-1)?.timestamp ?? '')}:${tokensAfter}`;
    // 记下这次压缩的尾巴：往后判断只认它之后那条回复的回报，前面那些旧用量不再参与。
    boundaryIndex = compacted.length;
    boundaryLast = compacted.at(-1);

    return {
      messages: compacted,
      summary,
      tokensBefore,
      tokensAfter,
      tokensEstimated: before.estimated,
      tokensReported: before.reported,
      summarizedMessages: toSummarize.length,
      keptMessages: toKeep.length,
      files,
    };
  };

  return { settings, estimate, measure, needsCompaction, compact };
}

/** 空正文且 stopReason 为 length：上下文被截断，模型没来得及说任何话。 */
export function isLengthEmptyReply(message: AgentMessage | undefined): boolean {
  if (message?.role !== 'assistant') return false;
  if (message.stopReason !== 'length') return false;
  const content = message.content;
  if (!Array.isArray(content) || content.length === 0) return true;
  return !content.some((item) => {
    const raw = item as unknown as Record<string, unknown>;
    if (raw['type'] === 'toolCall') return true;
    return (
      raw['type'] === 'text' && typeof raw['text'] === 'string' && raw['text'].trim().length > 0
    );
  });
}

/** length 结束时输出不超过这么多 token：上下文塞满了，不是正文写长了。 */
export const LENGTH_TRUNCATED_OUTPUT_TOKENS = 1024;

/**
 * 被 length 截断但吐了少量输出（现场：输出 418 token，正文是半截思考）：
 * 上下文已经塞满，压一次再重试这一轮；不能当成正文写长了就此收工。
 */
export function isLengthTruncatedReply(message: AgentMessage | undefined): boolean {
  if (message?.role !== 'assistant') return false;
  if (message.stopReason !== 'length') return false;
  // 空正文走 isLengthEmptyReply 那条路，不在这里重复判。
  if (isLengthEmptyReply(message)) return false;
  const content = message.content;
  if (Array.isArray(content)) {
    // 工具调用被截断是另一回事，不按上下文塞满处理。
    const hasToolCall = content.some(
      (item) => (item as unknown as Record<string, unknown>)['type'] === 'toolCall',
    );
    if (hasToolCall) return false;
  }
  return (message.usage?.output ?? 0) <= LENGTH_TRUNCATED_OUTPUT_TOKENS;
}

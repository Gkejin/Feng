// 风的会话存取：消息一产生就追加落盘；续接时修好被掐断的结尾。
// 压缩丢掉的原文另存同会话的归档文件，只追加不重写，可按关键词查。
import {
  appendFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import type { AgentMessage } from '@feng/agent-core';
import { getSessionsDir } from './config.ts';

/** 会话文件路径。 */
export function sessionFile(sessionsDir: string, sessionId: string): string {
  return join(sessionsDir, `${sessionId}.jsonl`);
}

/** 归档文件路径：跟主记录同目录，<会话号>.archive.jsonl。 */
export function archiveFile(file: string): string {
  return file.endsWith('.jsonl')
    ? `${file.slice(0, -'.jsonl'.length)}.archive.jsonl`
    : `${file}.archive.jsonl`;
}

/** 命中片段里关键词前后各留这么多字。 */
const SNIPPET_RADIUS = 200;

/** compaction.ts 写摘要时的固定开头；只有冒出新摘要的重写才算压缩，别把重试删掉的尾巴也归档。 */
const COMPACTION_MARKER = '[上下文摘要]';

/** 一条消息里能搜的文字：内容块里所有字符串都算，工具参数和结果也不漏。 */
function messageText(message: AgentMessage): string {
  const parts: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === 'string') parts.push(value);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value !== null && typeof value === 'object') Object.values(value).forEach(visit);
  };
  visit((message as { content?: unknown }).content);
  return parts.join('\n');
}

function encode(messages: AgentMessage[]): string {
  return messages.length > 0
    ? `${messages.map((message) => JSON.stringify(message)).join('\n')}\n`
    : '';
}

/** 读会话文件；进程被杀留下的半行末尾直接丢掉，前面的消息照用。 */
export function readSession(file: string): AgentMessage[] {
  if (!existsSync(file)) throw new Error(`会话文件不存在: ${file}`);
  const lines = readFileSync(file, 'utf8').split('\n');
  const lastNonEmpty = lines.reduce((found, line, index) => (line.trim() ? index : found), -1);
  const messages: AgentMessage[] = [];
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    try {
      messages.push(JSON.parse(line) as AgentMessage);
    } catch (error) {
      // 进程被杀可能把最后一行写了一半；只丢这一行，前面的照用。
      if (index !== lastNonEmpty) throw error;
    }
  });
  // 清掉整份重写被中途杀掉留下的 .tmp，免得越积越多；主记录读出来不受影响。
  const tmp = file + '.tmp';
  if (existsSync(tmp)) unlinkSync(tmp);
  return messages;
}

/**
 * 会话写入器：新增消息逐条追加；消息被删掉或改写（空回复重试、压缩）时整份重写对齐，
 * 避免把已经撤销的消息留在盘上，续接后也不会重复。
 */
export function createSessionWriter(file: string, initial: AgentMessage[]) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, encode(initial));
  let persisted = initial.slice();

  return {
    sync(messages: AgentMessage[]): void {
      let same = 0;
      while (
        same < persisted.length &&
        same < messages.length &&
        JSON.stringify(persisted[same]) === JSON.stringify(messages[same])
      ) {
        same += 1;
      }
      if (same === persisted.length) {
        // 只有新增：逐条追加，写到哪算哪，进程被杀时前面的消息不丢。
        for (let i = same; i < messages.length; i += 1) {
          appendFileSync(file, `${JSON.stringify(messages[i])}\n`);
        }
      } else {
        // 压缩会冒出一条新摘要，被压掉的原文（条数可能变少，也可能被摘要顶掉一条后条数不变）
        // 要在整份重写前先追加进归档。归档只追加，不跟着主记录重写；空回复重试、复读打断
        // 这些删尾巴的重写没有新摘要，不算压缩，不归档。
        if (
          messages.some(
            (message) =>
              message.role === 'user' &&
              messageText(message).includes(COMPACTION_MARKER) &&
              !persisted.some((old) => JSON.stringify(old) === JSON.stringify(message)),
          )
        ) {
          let prefix = 0;
          while (
            prefix < persisted.length &&
            prefix < messages.length &&
            JSON.stringify(persisted[prefix]) === JSON.stringify(messages[prefix])
          ) {
            prefix += 1;
          }
          let suffix = 0;
          while (
            suffix < persisted.length - prefix &&
            suffix < messages.length - prefix &&
            JSON.stringify(persisted[persisted.length - 1 - suffix]) ===
              JSON.stringify(messages[messages.length - 1 - suffix])
          ) {
            suffix += 1;
          }
          const dropped = persisted.slice(prefix, persisted.length - suffix);
          if (dropped.length > 0) {
            mkdirSync(dirname(file), { recursive: true });
            appendFileSync(archiveFile(file), encode(dropped));
          }
        }
        // 有删除或改写：整份重写，避免残留已撤销的消息。先写同目录的 .tmp 再改名，
        // 进程被杀也只会留下可清的 .tmp，不会把主记录写成半份。
        const tmp = file + '.tmp';
        writeFileSync(tmp, encode(messages));
        renameSync(tmp, file);
      }
      persisted = messages.slice();
    },
  };
}

interface ToolCallPart {
  type: 'toolCall';
  id: string;
  name: string;
}

/** 取助手消息里的工具调用块。 */
function toolCallsOf(message: AgentMessage): ToolCallPart[] {
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return [];
  return content.filter(
    (part): part is ToolCallPart =>
      typeof part === 'object' && part !== null && (part as { type?: unknown }).type === 'toolCall',
  );
}

/** 助手消息是不是被掐断的半截：aborted/error 或压根没写完 stopReason。 */
function isUnfinishedAssistant(message: AgentMessage): boolean {
  if (message.role !== 'assistant') return false;
  const reason = (message as { stopReason?: string }).stopReason;
  return reason === undefined || reason === 'aborted' || reason === 'error';
}

/**
 * 续接前把残缺结尾补成可继续的历史：
 * - 助手发了工具调用却没写回结果：补一条「进程中断」的错误结果，让 last 变成 toolResult；
 * - 末尾是没收尾的助手半截消息（aborted/error/没写完）：丢掉它，前面的历史照常留着。
 *   完整的助手回复保留，压缩依赖它的服务端用量回报。
 */
export function prepareResumedMessages(messages: AgentMessage[]): AgentMessage[] {
  const result = messages.slice();

  // 先丢掉末尾没收尾的助手半截，免得后面给它补出孤儿工具结果。
  while (result.length > 0) {
    const last = result[result.length - 1];
    if (last === undefined || !isUnfinishedAssistant(last)) break;
    result.pop();
  }

  for (let i = result.length - 1; i >= 0; i -= 1) {
    const message = result[i];
    if (message?.role !== 'assistant') continue;
    const calls = toolCallsOf(message);
    if (calls.length === 0) continue;
    const answered = new Set<string>();
    for (let j = i + 1; j < result.length; j += 1) {
      const later = result[j] as { role?: string; toolCallId?: unknown };
      if (later.role === 'toolResult' && typeof later.toolCallId === 'string') {
        answered.add(later.toolCallId);
      }
    }
    const missing = calls.filter((call) => !answered.has(call.id));
    if (missing.length === 0) continue;
    const synthetic: AgentMessage[] = missing.map((call) => ({
      role: 'toolResult',
      toolCallId: call.id,
      toolName: call.name,
      content: [{ type: 'text', text: '进程中断，工具结果丢失，请重试。' }],
      isError: true,
      timestamp: Date.now(),
    }));
    result.splice(i + 1, 0, ...synthetic);
  }

  return result;
}

/** 归档里的一条命中。 */
export interface ArchiveHit {
  /** 归档文件中的行号，从 1 开始。 */
  line: number;
  role: string;
  timestamp?: number;
  /** 关键词前后各 200 字的片段。 */
  snippet: string;
}

/**
 * 按关键词查某个会话的归档：逐行读，不把整份归档载入内存。
 * 命中后只留前后各 200 字；limit 控制最多返回几条。
 */
export async function searchArchive(
  sessionId: string,
  keyword: string,
  limit = 20,
  sessionsDir: string = getSessionsDir(),
): Promise<ArchiveHit[]> {
  const file = archiveFile(sessionFile(sessionsDir, sessionId));
  const needle = keyword.trim();
  if (!needle || !existsSync(file) || limit <= 0) return [];

  const hits: ArchiveHit[] = [];
  const reader = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  try {
    let lineNo = 0;
    for await (const line of reader) {
      lineNo += 1;
      if (!line.includes(needle)) continue;
      try {
        const message = JSON.parse(line) as AgentMessage;
        const text = messageText(message);
        const at = text.indexOf(needle);
        if (at < 0) continue;
        hits.push({
          line: lineNo,
          role: message.role,
          timestamp: message.timestamp,
          snippet: text.slice(
            Math.max(0, at - SNIPPET_RADIUS),
            at + needle.length + SNIPPET_RADIUS,
          ),
        });
        if (hits.length >= limit) break;
      } catch {
        // 进程被杀留下的半行：跳过，前面的命中照用。
      }
    }
  } finally {
    reader.close();
  }
  return hits;
}

/** 删会话记录时把同会话的归档一起删掉，不留孤立的原文。 */
export function deleteSession(sessionsDir: string, sessionId: string): void {
  const file = sessionFile(sessionsDir, sessionId);
  for (const target of [file, archiveFile(file)]) {
    if (existsSync(target)) unlinkSync(target);
  }
}

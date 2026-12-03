// 风的会话存取：消息一产生就追加落盘；续接时修好被掐断的结尾。
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentMessage } from '@feng/agent-core';

/** 会话文件路径。 */
export function sessionFile(sessionsDir: string, sessionId: string): string {
  return join(sessionsDir, `${sessionId}.jsonl`);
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
        // 有删除或改写：整份重写，避免残留已撤销的消息。
        writeFileSync(file, encode(messages));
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
    if (message === undefined || message.role !== 'assistant') continue;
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

import { randomUUID } from 'node:crypto';
import { KNOWLEDGE_COMMAND_EVENT, KNOWLEDGE_STATE_EVENT } from '@feng/contracts';
import type { TaskMcpKnowledgeCommand } from '@feng/contracts';
import type { ShellCommand } from './base-events';

/**
 * 任务中心 MCP 的资料库命令由外壳经基座转给 knowledge 插件：
 * 发出去带 requestId，回执按 requestId 认领；插件没开就报人话。
 * 旧的外壳纯函数路径（knowledge-mcp.ts）先留着，第 7 轮删。
 */

const PLUGIN_ID = 'knowledge';
const NOT_ENABLED = '资料库插件没开：在设置的插件里打开它';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 从 sendCommandWithState 的回执里按 requestId 认领这一条状态。 */
function receiptOf(reply: unknown, requestId: string): Record<string, unknown> | null {
  if (!isRecord(reply)) return null;
  const states = reply['states'];
  if (!isRecord(states)) return null;
  const entry = states[KNOWLEDGE_STATE_EVENT];
  if (!isRecord(entry)) return null;
  // 插件把回执放在 state 字段里（gemini 那套）；knowledge 插件当前是平铺在事件上的，两种都认。
  const state = isRecord(entry['state']) ? entry['state'] : entry;
  const match = (item: unknown): item is Record<string, unknown> => {
    if (!isRecord(item)) return false;
    const seen = item['requestId'];
    // 回执带 requestId 时只认自己那条；插件没回显时按 mcp 这条回执认。
    return typeof seen === 'string' ? seen === requestId : item['op'] === 'mcp';
  };
  const candidates: unknown[] = Array.isArray(state)
    ? state
    : [state, ...(Array.isArray(state['results']) ? (state['results'] as unknown[]) : [])];
  for (const item of candidates) {
    if (match(item)) return item;
  }
  return null;
}

export async function handleKnowledgeMcpViaPlugin(
  command: TaskMcpKnowledgeCommand,
  send: (command: ShellCommand) => Promise<unknown>,
): Promise<Record<string, unknown>> {
  const requestId = 'knowledge-' + randomUUID();
  const reply = await send({
    type: 'plugin:event',
    pluginId: PLUGIN_ID,
    event: KNOWLEDGE_COMMAND_EVENT,
    payload: { op: 'mcp', command, requestId },
  });
  const receipt = receiptOf(reply, requestId);
  if (receipt === null) throw new Error(NOT_ENABLED);
  if (receipt['ok'] === false) {
    throw new Error(
      typeof receipt['error'] === 'string' && receipt['error'] !== ''
        ? receipt['error']
        : NOT_ENABLED,
    );
  }
  const result = receipt['result'];
  if (!isRecord(result)) throw new Error(NOT_ENABLED);
  return result;
}

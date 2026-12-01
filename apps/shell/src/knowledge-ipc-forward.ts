import { randomUUID } from 'node:crypto';
import { KNOWLEDGE_COMMAND_EVENT, KNOWLEDGE_STATE_EVENT } from '@feng/contracts';
import type { ShellCommand } from './base-events';

/**
 * 界面三条资料库通道经基座转给 knowledge 插件：发出去带 requestId，
 * 回执按 requestId（插件没回显时按 op）从 states['knowledge/state'] 认领，
 * result 原样交回界面，返回形状不动。旧的外壳纯函数路径留到第 7 轮删。
 */

const PLUGIN_ID = 'knowledge';
const NOT_ENABLED = '资料库插件没开：在设置的插件里打开它';

export type KnowledgeIpcOp = 'graph' | 'images' | 'recommend' | 'passages';

export type KnowledgeSend = (command: ShellCommand) => Promise<unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 从 sendCommandWithState 的回执里认领这一条状态。 */
function receiptOf(
  reply: unknown,
  op: KnowledgeIpcOp,
  requestId: string,
): Record<string, unknown> | null {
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
    // 插件回显了 requestId 就只认自己那条；没回显（knowledge 插件现在这样）按 op 认。
    return typeof seen === 'string' ? seen === requestId : item['op'] === op;
  };
  const candidates: unknown[] = Array.isArray(state)
    ? state
    : [state, ...(Array.isArray(state['results']) ? (state['results'] as unknown[]) : [])];
  for (const item of candidates) {
    if (match(item)) return item;
  }
  return null;
}

/** 发一条资料库命令给插件，把插件的 result 原样带回去；插件没开给人话。 */
export async function forwardKnowledgeIpcCommand(
  op: KnowledgeIpcOp,
  payload: Record<string, unknown>,
  send: KnowledgeSend,
): Promise<unknown> {
  const requestId = 'knowledge-' + randomUUID();
  let reply: unknown;
  try {
    reply = await send({
      type: 'plugin:event',
      pluginId: PLUGIN_ID,
      event: KNOWLEDGE_COMMAND_EVENT,
      payload: { ...payload, op, requestId },
    });
  } catch {
    // 插件不在清单里、基座没连上等：界面只看到「插件没开」这一句。
    throw new Error(NOT_ENABLED);
  }
  const receipt = receiptOf(reply, op, requestId);
  if (receipt === null) throw new Error(NOT_ENABLED);
  if (receipt['ok'] === false) {
    throw new Error(
      typeof receipt['error'] === 'string' && receipt['error'] !== ''
        ? receipt['error']
        : NOT_ENABLED,
    );
  }
  return receipt['result'];
}

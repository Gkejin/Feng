import { randomUUID } from 'node:crypto';
import { GEMINI_BRIDGE_COMMAND_EVENT, GEMINI_BRIDGE_STATE_EVENT } from '@feng/contracts';
import type { TaskMcpGeminiCommand } from '@feng/contracts';
import type { ShellCommand } from './base-events';

/**
 * 任务中心 MCP 的 Gemini 命令由外壳转给 gemini-bridge：ask 排队拿编号，result 按编号取结果。
 * 一次命令只认带自己 requestId 的那条回执，别把上一次的旧状态当成这次的答案。
 */

const PLUGIN_ID = 'gemini-bridge';
const NOT_ENABLED = 'Gemini 网页版插件没开：在设置里打开它，再在 Chrome 里装好扩展';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 从 sendCommandWithState 的回执里按 requestId 认领这一条状态。 */
function receiptOf(reply: unknown, requestId: string): Record<string, unknown> | null {
  if (!isRecord(reply)) return null;
  const states = reply['states'];
  if (!isRecord(states)) return null;
  const entry = states[GEMINI_BRIDGE_STATE_EVENT];
  if (!isRecord(entry)) return null;
  const state = entry['state'];
  const match = (item: unknown): item is Record<string, unknown> =>
    isRecord(item) && item['requestId'] === requestId;
  if (match(state)) return state;
  if (isRecord(state)) {
    const list = state['results'];
    if (Array.isArray(list)) {
      const found = list.find<Record<string, unknown>>(match);
      return found ?? null;
    }
  }
  if (Array.isArray(state)) {
    const found = state.find(match);
    return found ?? null;
  }
  return null;
}

export async function handleGeminiMcp(
  command: TaskMcpGeminiCommand,
  send: (command: ShellCommand) => Promise<unknown>,
): Promise<Record<string, unknown>> {
  const requestId = 'gemini-' + randomUUID();
  const payload: Record<string, unknown> =
    command.op === 'ask'
      ? {
          op: 'ask',
          prompt: command.prompt,
          ...(command.deepResearch === true ? { deepResearch: true } : {}),
          requestId,
        }
      : { op: 'result', id: command.id, requestId };
  const reply = await send({
    type: 'plugin:event',
    pluginId: PLUGIN_ID,
    event: GEMINI_BRIDGE_COMMAND_EVENT,
    payload,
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
  const step =
    typeof receipt['step'] === 'string' && receipt['step'] !== ''
      ? { step: receipt['step'] }
      : {};
  if (command.op === 'ask') {
    return {
      id: typeof receipt['id'] === 'string' ? receipt['id'] : '',
      status: typeof receipt['status'] === 'string' ? receipt['status'] : 'queued',
      ...step,
    };
  }
  return {
    status: typeof receipt['status'] === 'string' ? receipt['status'] : 'failed',
    ...step,
    ...(typeof receipt['answer'] === 'string' ? { answer: receipt['answer'] } : {}),
    ...(Array.isArray(receipt['links']) ? { links: receipt['links'] } : {}),
    ...(typeof receipt['error'] === 'string' && receipt['error'] !== ''
      ? { error: receipt['error'] }
      : {}),
  };
}

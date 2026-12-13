import { randomUUID } from 'node:crypto';
import { KNOWLEDGE_COMMAND_EVENT, KNOWLEDGE_STATE_EVENT } from '@feng/contracts';
import type { ShellCommand } from './base-events';

/**
 * 界面三条资料库通道经基座转给 knowledge 插件：发出去带 requestId，
 * 回执按 requestId（插件没回显时按 op）从 states['knowledge/state'] 认领，
 * result 原样交回界面，返回形状不动。旧的外壳纯函数路径留到第 7 轮删。
 */

const PLUGIN_ID = 'knowledge';
const NOT_ENABLED = '资料库插件没开：在左栏的「插件中心」打开它';
/**
 * 插件里整次搜索的模型预算有 60 秒（KNOWLEDGE_SEARCH_BUDGET_MS）：外壳要等得比它长，
 * 否则模型一慢外壳先到点，插件随后送来的字面结果兜底收不到，还错报成插件没开。
 */
export const KNOWLEDGE_FORWARD_TIMEOUT_MS = 75_000;
/** 直接回答等主力模型答完，比别的通道长：慢模型答长一点不再报「没等到」，后台还在算。 */
export const KNOWLEDGE_ASK_TIMEOUT_MS = 180_000;
const TIMED_OUT = '资料库这次等得太久，没等到结果';
const ASK_BUSY = '上一次回答还在后台算，等它结束再问';

export type KnowledgeIpcOp = 'graph' | 'images' | 'recommend' | 'passages' | 'ask';

export type KnowledgeSend = (command: ShellCommand) => Promise<unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 直接回答的入参上限：问句、段数、每段正文各挡一道，别把整个模型预算喂给一段失控输入。 */
const ASK_MAX_QUESTION_LENGTH = 2_000;
const ASK_MAX_PASSAGES = 20;
const ASK_MAX_PASSAGE_LENGTH = 20_000;
const BAD_ASK = '知识命令格式不对';

/** 界面传来的段落是文本数组（每段 { text }，也收纯文本）；交给插件时统一成 { text }。 */
function askFieldsFrom(payload: Record<string, unknown>): {
  question: string;
  passages: { text: string }[];
} {
  const question = payload['question'];
  if (
    typeof question !== 'string' ||
    question.trim() === '' ||
    question.length > ASK_MAX_QUESTION_LENGTH
  ) {
    throw new Error(BAD_ASK);
  }
  const raw = payload['passages'];
  if (!Array.isArray(raw) || raw.length > ASK_MAX_PASSAGES) throw new Error(BAD_ASK);
  const passages = raw.map((item: unknown) => {
    const text = typeof item === 'string' ? item : isRecord(item) ? item['text'] : undefined;
    if (typeof text !== 'string' || text.length > ASK_MAX_PASSAGE_LENGTH) throw new Error(BAD_ASK);
    return { text };
  });
  return { question, passages };
}

/** 发命令前先过一遍入参：ask 不合法就别惊动插件，两种转发路共用。 */
function outgoingPayload(
  op: KnowledgeIpcOp,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  return op === 'ask' ? { ...payload, ...askFieldsFrom(payload) } : payload;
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
  const outgoing = outgoingPayload(op, payload);
  const requestId = 'knowledge-' + randomUUID();
  let reply: unknown;
  try {
    reply = await send({
      type: 'plugin:event',
      pluginId: PLUGIN_ID,
      event: KNOWLEDGE_COMMAND_EVENT,
      payload: { ...outgoing, op, requestId },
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

interface Waiter {
  readonly resolve: (state: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

export interface KnowledgeForward {
  /** 转一条命令给插件，等它按 requestId 回的那条状态，把 result 交回界面。 */
  forward: (op: KnowledgeIpcOp, payload: Record<string, unknown>) => Promise<unknown>;
  /** 壳收到插件事件时调它；认领了这一条回执返回 true。 */
  acceptEvent: (event: unknown) => boolean;
}

/**
 * 基座的命令回包里只有插件列表，插件那条 knowledge/state 是随后才到的另一条事件，
 * 而且 recentStates 只留同类型最后一条：图谱状态会把推荐状态挤掉，按 op 认就会认错。
 * 因此命令里带 requestId、插件原样回显，这里按它认领，等真正的那条回执。
 */
export function createKnowledgeForward(
  send: KnowledgeSend,
  timeoutMs = KNOWLEDGE_FORWARD_TIMEOUT_MS,
  askTimeoutMs = KNOWLEDGE_ASK_TIMEOUT_MS,
): KnowledgeForward {
  const waiters = new Map<string, Waiter>();
  let askInFlight = false;

  function acceptEvent(event: unknown): boolean {
    if (!isRecord(event) || event['type'] !== KNOWLEDGE_STATE_EVENT) return false;
    const requestId = event['requestId'];
    if (typeof requestId !== 'string') return false;
    const waiter = waiters.get(requestId);
    if (waiter === undefined) return false;
    waiters.delete(requestId);
    clearTimeout(waiter.timer);
    waiter.resolve(event);
    return true;
  }

  async function forward(op: KnowledgeIpcOp, payload: Record<string, unknown>): Promise<unknown> {
    const outgoing = outgoingPayload(op, payload);
    const isAsk = op === 'ask';
    // 直接回答同一时间只放一个在飞：连点或取消后再问，别把后台模型调用叠成一串白花钱。
    if (isAsk && askInFlight) return { ok: false, reason: ASK_BUSY };
    if (isAsk) askInFlight = true;
    try {
      const requestId = 'knowledge-' + randomUUID();
      const waitMs = isAsk ? askTimeoutMs : timeoutMs;
      const receipt = new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(requestId);
          // 等回执等到超时是「太慢」，不是「插件没开」：两者分开报，界面才不会指错路。
          reject(new Error(TIMED_OUT));
        }, waitMs);
        waiters.set(requestId, { resolve, reject, timer });
      });
      try {
        await send({
          type: 'plugin:event',
          pluginId: PLUGIN_ID,
          event: KNOWLEDGE_COMMAND_EVENT,
          payload: { ...outgoing, op, requestId },
        });
      } catch {
        const waiter = waiters.get(requestId);
        if (waiter !== undefined) {
          clearTimeout(waiter.timer);
          waiters.delete(requestId);
        }
        throw new Error(NOT_ENABLED);
      }
      const state = await receipt;
      if (state['ok'] === false) {
        const reason = state['error'];
        throw new Error(typeof reason === 'string' && reason !== '' ? reason : NOT_ENABLED);
      }
      return state['result'];
    } finally {
      if (isAsk) askInFlight = false;
    }
  }

  return { forward, acceptEvent };
}

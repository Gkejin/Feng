import { randomUUID } from 'node:crypto';
import { MODEL_SERVICES_COMMAND_EVENT, MODEL_SERVICES_STATE_EVENT } from '@feng/contracts';
import type { ShellCommand } from './base-events';

/**
 * 界面「模型服务」通道经基座转给 model-services 插件。
 * 基座的命令回包里只有插件列表，插件那条 model-services/state 是随后到的另一条事件，
 * 所以命令里带 requestId、插件原样回显，这里按它认领回执、把 result 交给界面：
 * 界面要的新服务编号、密钥状态都在这一条 result 里，回包里没有。
 */

const PLUGIN_ID = 'model-services';
const RECEIPT_TIMEOUT_MS = 30_000;
const NOT_ENABLED = '模型服务插件没开：在设置的插件里打开它';

export type ModelServicesSend = (command: ShellCommand) => Promise<unknown>;

interface Waiter {
  readonly resolve: (state: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

export interface ModelServicesForward {
  /** 转一条命令给插件，等它按 requestId 回的那条状态，把 result 交回界面。 */
  forward: (payload: Record<string, unknown>) => Promise<unknown>;
  /** 壳收到插件事件时调它：认领了这一条回执返回 true。 */
  acceptEvent: (event: unknown) => boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createModelServicesForward(
  send: ModelServicesSend,
  timeoutMs = RECEIPT_TIMEOUT_MS,
): ModelServicesForward {
  const waiters = new Map<string, Waiter>();

  function acceptEvent(event: unknown): boolean {
    if (!isRecord(event) || event['type'] !== MODEL_SERVICES_STATE_EVENT) return false;
    const requestId = event['requestId'];
    if (typeof requestId !== 'string') return false;
    const waiter = waiters.get(requestId);
    if (waiter === undefined) return false;
    waiters.delete(requestId);
    clearTimeout(waiter.timer);
    waiter.resolve(event);
    return true;
  }

  async function forward(payload: Record<string, unknown>): Promise<unknown> {
    const requestId = `model-services-${randomUUID()}`;
    const receipt = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(requestId);
        reject(new Error(NOT_ENABLED));
      }, timeoutMs);
      waiters.set(requestId, { resolve, reject, timer });
    });
    try {
      await send({
        type: 'plugin:event',
        pluginId: PLUGIN_ID,
        event: MODEL_SERVICES_COMMAND_EVENT,
        payload: { ...payload, requestId },
      });
    } catch {
      // 插件不在清单里、基座没连上：撤掉等待，界面只看到「插件没开」这一句。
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
  }

  return { forward, acceptEvent };
}

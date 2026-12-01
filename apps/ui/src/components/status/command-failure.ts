/** S15 命令失败：把错误码翻成一句人话，界面不露原始取值和英文键名。 */
import { redact } from '@feng/redact';

export type CommandAction = 'plugin:load' | 'plugin:unload';

export interface CommandFailureView {
  readonly code: string;
  readonly message: string;
  readonly cause: unknown;
  readonly action: CommandAction;
  readonly pluginId: string;
}

const MESSAGES: Readonly<Record<string, string>> = {
  PLUGIN_NOT_FOUND: '插件不在清单里，这次没改动插件。',
  UNLOAD_BLOCKED: '还有成员在用，这次没卸掉。',
  BASE_DISCONNECTED: '风的后台服务断开了，这次操作没发出去。',
  BASE_NOT_READY: '风的后台服务还没连上，这次操作暂时发不出去。',
  COMMAND_TIMEOUT: '命令超时，插件状态没改动。',
};

/** 只有登记过的码才有专门文案；COMMAND_FAILED 这类笼统码交给错误指引。 */
export function specificFailureMessage(code: string): string | undefined {
  return MESSAGES[code];
}

/** 未登记的码也给人话，不把英文码塞进主句。 */
export function failureMessage(code: string): string {
  return specificFailureMessage(code) ?? '这一步没成，插件状态没改动。';
}

/** 错误对象里的文字统一打码，令牌、密码和本机路径不进界面。 */
function redactValue(value: unknown): unknown {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map((item: unknown) => redactValue(item));
  if (typeof value === 'object' && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) result[key] = redactValue(item);
    return result;
  }
  return value;
}

/** 从拒绝出来的错误对象里取码与原始信息；取不到就归到通用失败码。 */
export function toCommandFailure(
  error: unknown,
  action: CommandAction,
  pluginId: string,
): CommandFailureView {
  const record = (error ?? {}) as Record<string, unknown>;
  const rawCode = record['code'];
  const rawMessage = record['message'];
  return {
    code: typeof rawCode === 'string' && rawCode !== '' ? rawCode : 'COMMAND_FAILED',
    message: typeof rawMessage === 'string' ? redact(rawMessage) : '',
    cause: redactValue(record['cause']),
    action,
    pluginId,
  };
}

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
  PLUGIN_NOT_FOUND: '没能改插件开关：找不到这个插件，什么都没动。',
  UNLOAD_BLOCKED: '没能关掉这个插件：还有成员在用它。等它们做完再关。',
  BASE_DISCONNECTED: '没能把这一步发给风的后台：后台断开了。重启风再试。',
  BASE_NOT_READY: '没能把这一步发给风的后台：后台还没连上。稍等一会儿再试。',
  COMMAND_TIMEOUT: '没能改插件开关：等了太久没回话，插件状态没动。再试一次。',
};

/** 只有登记过的码才有专门文案；COMMAND_FAILED 这类笼统码交给错误指引。 */
export function specificFailureMessage(code: string): string | undefined {
  return MESSAGES[code];
}

/** 未登记的码也给人话，不把英文码塞进主句。 */
export function failureMessage(code: string): string {
  return specificFailureMessage(code) ?? '没能改插件开关：原因不明，插件状态没动。再试一次。';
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

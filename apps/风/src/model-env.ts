// 风启动时认外壳注入的模型环境变量；这里是纯逻辑，不读进程、不打日志。
import { FENG_MODEL_ENV } from '@feng/contracts';

export const CUSTOM_MODEL_MAX_TOKENS = 16000;

export interface FengModelConfig {
  服务: string;
  接口: string;
  地址: string;
  模型名: string;
  密钥: string;
  上下文窗口?: number;
  单次最多输出: number;
}

export type ModelEnvironment = Readonly<Record<string, string | undefined>>;

type ModelEnvironmentResult =
  | {
      readonly ok: true;
      readonly api: 'anthropic-messages' | 'openai-completions';
      readonly baseUrl: string;
      readonly model: string;
      readonly apiKey: string;
    }
  | { readonly ok: false; readonly notice?: string };

function readModelEnvironment(env: ModelEnvironment): ModelEnvironmentResult {
  const api = env[FENG_MODEL_ENV.api]?.trim();
  const baseUrl = env[FENG_MODEL_ENV.baseUrl]?.trim();
  const model = env[FENG_MODEL_ENV.model]?.trim();
  const apiKey = env[FENG_MODEL_ENV.apiKey];
  // 环境变量明确给了空密钥是免密启动（外壳那边选了 secretRef 为 0 的本机服务）；
  // 一个变量都没给才是默认路径，这两者不一样。
  const keyless = apiKey === '';
  const values = [api, baseUrl, model, apiKey];
  // 一个都没给是正常的默认路径，不额外刷一行提示。
  if (values.every((value) => value === undefined)) return { ok: false };

  if (
    typeof api !== 'string' ||
    api.trim() === '' ||
    typeof baseUrl !== 'string' ||
    baseUrl.trim() === '' ||
    typeof model !== 'string' ||
    model.trim() === '' ||
    typeof apiKey !== 'string' ||
    (!keyless && apiKey.trim() === '')
  ) {
    const missing = [
      [FENG_MODEL_ENV.api, api],
      [FENG_MODEL_ENV.baseUrl, baseUrl],
      [FENG_MODEL_ENV.model, model],
      ...(keyless ? [] : [[FENG_MODEL_ENV.apiKey, apiKey]]),
    ]
      .filter(([, value]) => typeof value !== 'string' || value.trim() === '')
      .map(([name]) => name);
    return { ok: false, notice: `模型环境变量未使用：缺少 ${missing.join('、')}` };
  }
  if (api !== 'anthropic-messages' && api !== 'openai-completions') {
    return { ok: false, notice: `模型环境变量未使用：${FENG_MODEL_ENV.api} 不是支持的接口` };
  }
  return { ok: true, api, baseUrl, model, apiKey };
}

/** 环境变量不齐或接口不支持时，给命令行第一行一句不带值、更不带密钥的说明。 */
export function modelEnvironmentNotice(env: ModelEnvironment): string | undefined {
  const result = readModelEnvironment(env);
  return result.ok ? undefined : result.notice;
}

/** 三个变量齐全、接口受支持且密钥是文字（可为空表示免密）时覆盖模型设置；否则原样返回同一个设置对象。 */
export function applyModelEnvironment<T extends { 模型: FengModelConfig }>(
  settings: T,
  env: ModelEnvironment,
): { readonly settings: T; readonly notice?: string } {
  const result = readModelEnvironment(env);
  if (!result.ok) return { settings, ...(result.notice ? { notice: result.notice } : {}) };
  return {
    settings: {
      ...settings,
      模型: {
        ...settings.模型,
        服务: 'custom',
        接口: result.api,
        地址: result.baseUrl,
        模型名: result.model,
        密钥: result.apiKey,
        单次最多输出: CUSTOM_MODEL_MAX_TOKENS,
      },
    },
  };
}

/** 把密钥原文替换掉；同时照顾 JSON 字符串里转义后的形式。 */
export function redactSecretText(text: string, secrets: readonly (string | undefined)[]): string {
  let result = text;
  const variants = new Set<string>();
  for (const secret of secrets) {
    if (!secret) continue;
    variants.add(secret);
    variants.add(JSON.stringify(secret).slice(1, -1));
  }
  for (const secret of [...variants].sort((a, b) => b.length - a.length)) {
    result = result.split(secret).join('[已脱敏]');
  }
  return result;
}

/** 会话消息和输出事件落盘前递归脱敏，不修改原对象。 */
export function redactSecrets<T>(value: T, secrets: readonly (string | undefined)[]): T {
  if (typeof value === 'string') return redactSecretText(value, secrets) as T;
  if (Array.isArray(value)) {
    return (value as unknown[]).map((item) => redactSecrets(item, secrets)) as T;
  }
  if (typeof value === 'object' && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[redactSecretText(key, secrets)] = redactSecrets(item, secrets);
    }
    return result as T;
  }
  return value;
}

/**
 * 上游实际回话用的模型名（AssistantMessage.responseModel）。经 Magpie 这类路由时，
 * 设置里的「模型名」是路由组名，真正答话的模型只有回包里才有；没有给空串。
 */
export function responseModelOf(message: unknown): string {
  if (typeof message !== 'object' || message === null) return '';
  const record = message as { role?: unknown; responseModel?: unknown };
  if (record.role !== 'assistant' || typeof record.responseModel !== 'string') return '';
  return record.responseModel.trim();
}

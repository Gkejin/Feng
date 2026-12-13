/**
 * 管家服务商配置：只存接口信息、模型名和密钥编号，不存密钥本体。
 * 这一件只把配置喂给智能体循环；真正取密钥由后面的件接。
 */

export const PROVIDER_TYPES = Object.freeze(['openai-compatible', 'anthropic']);

export const DEFAULT_PROVIDER_CONFIGS = Object.freeze([
  Object.freeze({
    name: 'fake-local',
    type: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:0/v1',
    model: 'fake-model',
    secretRef: 1,
  }),
]);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyText(value, label, index) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`服务商配置[${index + 1}] 的 ${label} 必须是非空文字`);
  }
  return value;
}

function apiOf(type) {
  return type === 'anthropic' ? 'anthropic-messages' : 'openai-completions';
}

/** 对外只暴露编号，不暴露任何密钥内容。 */
export function normalizeProviderConfigs(configs = DEFAULT_PROVIDER_CONFIGS) {
  if (!Array.isArray(configs)) {
    throw new Error('服务商配置必须是列表');
  }
  return Object.freeze(
    configs.map((item, index) => {
      if (!isRecord(item)) {
        throw new Error(`服务商配置[${index + 1}] 必须是对象`);
      }
      const name = nonEmptyText(item['name'], 'name', index);
      const type = item['type'];
      if (!PROVIDER_TYPES.includes(type)) {
        throw new Error(`服务商配置[${index + 1}] 的 type 只能是 openai-compatible 或 anthropic`);
      }
      const baseUrl = nonEmptyText(item['baseUrl'], 'baseUrl', index);
      const model = nonEmptyText(item['model'], 'model', index);
      const secretRef = item['secretRef'];
      if (!Number.isInteger(secretRef) || secretRef < 1) {
        throw new Error(`服务商配置[${index + 1}] 的 secretRef 必须是正整数编号`);
      }
      return Object.freeze({ name, type, baseUrl, model, secretRef });
    }),
  );
}

/** 转成 agent-core 接受的 pi-ai 模型描述；这里没有 apiKey，也不会去读密钥。 */
export function toAgentModel(config) {
  const provider = normalizeProviderConfigs([config])[0];
  return Object.freeze({
    id: provider.model,
    name: provider.name,
    api: apiOf(provider.type),
    provider: provider.name,
    baseUrl: provider.baseUrl,
    input: ['text'],
    reasoning: false,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 4096,
  });
}

import { FENG_MODEL_ENV } from '@feng/contracts';
import { describe, expect, it } from 'vitest';
import {
  applyModelEnvironment,
  CUSTOM_MODEL_MAX_TOKENS,
  modelEnvironmentNotice,
  type FengModelConfig,
  responseModelOf,
} from './model-env.ts';

const settings = {
  模型: {
    服务: 'magpie',
    接口: 'anthropic-messages',
    地址: 'http://127.0.0.1:3425',
    模型名: 'group/group',
    密钥: 'old-secret',
    上下文窗口: 200000,
    单次最多输出: 32000,
  },
  工具: {},
};

const env = {
  [FENG_MODEL_ENV.api]: 'openai-completions',
  [FENG_MODEL_ENV.baseUrl]: 'https://example.invalid/v1',
  [FENG_MODEL_ENV.model]: 'my-model',
  [FENG_MODEL_ENV.apiKey]: 'env-secret',
};

describe('风的模型环境变量', () => {
  it.each(['anthropic-messages', 'openai-completions'])(
    '四个变量齐全时覆盖为 custom 模型，单次最多输出改为 16000（%s）',
    (api) => {
      const result = applyModelEnvironment(settings, { ...env, [FENG_MODEL_ENV.api]: api });

      expect(result.notice).toBeUndefined();
      expect(result.settings).not.toBe(settings);
      expect(result.settings.模型).toEqual({
        服务: 'custom',
        接口: api,
        地址: 'https://example.invalid/v1',
        模型名: 'my-model',
        密钥: 'env-secret',
        上下文窗口: 200000,
        单次最多输出: CUSTOM_MODEL_MAX_TOKENS,
      });
      expect(result.settings.模型.单次最多输出).toBe(16000);
      expect(settings.模型.服务).toBe('magpie');
      expect(settings.模型.模型名).toBe('group/group');
    },
  );

  it.each(Object.values(FENG_MODEL_ENV))('缺少 %s 时不覆盖，并给出不含密钥的原因', (name) => {
    const incomplete: Record<string, string | undefined> = { ...env };
    delete incomplete[name];
    const result = applyModelEnvironment(settings, incomplete);

    expect(result.settings).toBe(settings);
    expect(result.notice).toContain(name);
    expect(result.notice).not.toContain('env-secret');
  });

  it('接口不认识时不覆盖，并说明原因', () => {
    const result = applyModelEnvironment(settings, {
      ...env,
      [FENG_MODEL_ENV.api]: 'openai-responses',
    });

    expect(result.settings).toBe(settings);
    expect(result.notice).toContain(FENG_MODEL_ENV.api);
    expect(result.notice).not.toContain('openai-responses');
    expect(result.notice).not.toContain('env-secret');
  });

  it('环境变量给了空密钥是免密启动，照常覆盖且不报缺密钥', () => {
    const keylessEnv = { ...env, [FENG_MODEL_ENV.apiKey]: '' };
    const result = applyModelEnvironment(settings, keylessEnv);

    expect(result.notice).toBeUndefined();
    expect(result.settings).not.toBe(settings);
    expect(result.settings.模型).toMatchObject({
      服务: 'custom',
      模型名: 'my-model',
      密钥: '',
      单次最多输出: CUSTOM_MODEL_MAX_TOKENS,
    });
    expect(modelEnvironmentNotice(keylessEnv)).toBeUndefined();
  });

  it('密钥只给空白仍当缺失，不按免密处理', () => {
    const result = applyModelEnvironment(settings, { ...env, [FENG_MODEL_ENV.apiKey]: '   ' });
    expect(result.settings).toBe(settings);
    expect(result.notice).toContain(FENG_MODEL_ENV.apiKey);
  });

  it('没有注入环境变量时安静地沿用设置', () => {
    const result = applyModelEnvironment(settings, {});
    expect(result.settings).toBe(settings);
    expect(result.notice).toBeUndefined();
    expect(modelEnvironmentNotice({})).toBeUndefined();
  });

  it('设置类型允许保留可选上下文窗口', () => {
    const withoutWindow: { 模型: FengModelConfig; 工具: Record<string, boolean> } = {
      模型: { ...settings.模型, 上下文窗口: undefined },
      工具: {},
    };
    const result = applyModelEnvironment(withoutWindow, env);
    expect(result.settings.模型.上下文窗口).toBeUndefined();
  });
});

describe('responseModelOf', () => {
  it('只取助手消息里上游实际答话的模型名', () => {
    expect(
      responseModelOf({ role: 'assistant', model: 'group', responseModel: ' deepseek-v4 ' }),
    ).toBe('deepseek-v4');
    expect(responseModelOf({ role: 'assistant', model: 'group' })).toBe('');
    expect(responseModelOf({ role: 'user', responseModel: 'x' })).toBe('');
    expect(responseModelOf(null)).toBe('');
  });
});

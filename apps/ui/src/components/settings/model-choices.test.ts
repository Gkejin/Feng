import { describe, expect, it } from 'vitest';
import type { ModelService } from '@feng/contracts';
import {
  isServiceModel,
  MEMBER_MODEL_NOTE,
  modelChoicesOf,
  SERVICE_MODEL_WARNING,
} from './useModelChoices';

function service(id: string, name: string, models: string[], enabled = true): ModelService {
  return {
    id,
    type: 'anthropic',
    name,
    baseUrl: 'https://example.invalid',
    models,
    enabled,
    secretRef: 1,
  };
}

const services = [
  service('magpie', 'Magpie', ['gpt-5', 'claude-sonnet']),
  service('old', '旧服务', ['m-1'], false),
];

describe('模型下拉的选项：模型服务里开着的服务的勾选模型', () => {
  it('只列开着的服务，标签写「服务名 · 模型」', () => {
    expect(modelChoicesOf(services)).toEqual([
      { value: 'magpie/gpt-5', label: 'Magpie · gpt-5' },
      { value: 'magpie/claude-sonnet', label: 'Magpie · claude-sonnet' },
    ]);
  });
});

describe('分工规则里填的模型：成员只认自己的模型名', () => {
  it('「服务编号/模型名」、服务编号在模型服务清单里（开没开都算）的，判成成员不认', () => {
    expect(isServiceModel('magpie/gpt-5', services)).toBe(true);
    expect(isServiceModel('old/m-1', services)).toBe(true);
  });

  it('opus 这类成员自己认的名字、空串、服务编号找不到的都不判', () => {
    expect(isServiceModel('opus', services)).toBe(false);
    expect(isServiceModel('', services)).toBe(false);
    expect(isServiceModel('openai/gpt-5', services)).toBe(false);
    expect(isServiceModel('/gpt-5', services)).toBe(false);
  });

  it('区块下的说明和那格下的提示照规格写', () => {
    expect(MEMBER_MODEL_NOTE).toBe(
      '这里填成员自己认的模型名，照原样交给成员，比如 Claude Code 填 opus、sonnet。模型服务里的模型只给风和主会话用，成员不认；有的成员不支持单设模型，派活时会提示。',
    );
    expect(SERVICE_MODEL_WARNING).toBe(
      '这是模型服务里的模型，成员不认：改成成员自己认的模型名，或清空交给成员默认',
    );
  });
});

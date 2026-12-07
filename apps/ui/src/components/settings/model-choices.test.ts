import { describe, expect, it } from 'vitest';
import type { ModelService } from '@feng/contracts';
import { CUSTOM_MODEL, modelChoicesOf, modelValueState, selectValueOf } from './useModelChoices';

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

describe('原值怎么显示', () => {
  const choices = modelChoicesOf(services);

  it('空着是「交给成员默认」，在清单里就选中它', () => {
    expect(modelValueState('', choices, services)).toBe('empty');
    expect(modelValueState('magpie/gpt-5', choices, services)).toBe('listed');
    expect(selectValueOf('magpie/gpt-5', 'listed')).toBe('magpie/gpt-5');
  });

  it('是模型服务里的模型、服务关了或模型去掉了：写停用提示，下拉落回默认', () => {
    expect(modelValueState('old/m-1', choices, services)).toBe('stale');
    expect(modelValueState('magpie/removed', choices, services)).toBe('stale');
    expect(selectValueOf('old/m-1', 'stale')).toBe('');
  });

  it('opus 这类命令行模型名按「自己填」显示原值，不报停用', () => {
    expect(modelValueState('opus', choices, services)).toBe('custom');
    expect(modelValueState('gpt-5-codex', choices, services)).toBe('custom');
    expect(selectValueOf('opus', 'custom')).toBe(CUSTOM_MODEL);
  });
});

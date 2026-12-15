import { describe, expect, it } from 'vitest';
import { MEMBER_THINKING_NATIVE, memberThinkingValue } from '@feng/contracts';

const { createRegistry, defaultRegistry } =
  await import('../../plugins/member-registry/registry.mjs');
const { fitConfigValue } = await import('../../plugins/acp-driver/config-values.mjs');

describe('思考程度八档按成员映射', () => {
  it('契约：auto 不发，none 在能关思考的成员上发关闭值，不能关就取最低档，超出取最高档', () => {
    const spec = { key: 'effort', levels: ['low', 'medium', 'high'] as const };
    expect(memberThinkingValue('auto', spec)).toBeUndefined();
    expect(memberThinkingValue('none', spec)).toBe('low');
    expect(memberThinkingValue('none', { ...spec, offValue: 'off' })).toBe('off');
    expect(memberThinkingValue('max', spec)).toBe('high');
    expect(memberThinkingValue('medium', spec)).toBe('medium');
    expect(MEMBER_THINKING_NATIVE).toBe('native');
  });

  it('Claude：auto 不下发思考档，none、minimal 落到 low，max 原样', () => {
    const registry = defaultRegistry();
    expect(registry.resolveLaunchWithOverrides('claude', { effort: 'auto' })).toMatchObject({
      unsupported: false,
    });
    expect(
      registry.resolveLaunchWithOverrides('claude', { effort: 'auto' }).configOverrides?.['effort'],
    ).toBeUndefined();
    for (const chosen of ['none', 'minimal']) {
      expect(
        registry.resolveLaunchWithOverrides('claude', { effort: chosen }).configOverrides,
      ).toEqual({ effort: 'low' });
    }
    expect(
      registry.resolveLaunchWithOverrides('claude', { effort: 'max' }).configOverrides,
    ).toEqual({ effort: 'max' });
  });

  it('Codex：max 落到 xhigh 写进启动参数，auto 不带思考参数', () => {
    const registry = defaultRegistry();
    const max = registry.resolveLaunchWithOverrides('codex', { effort: 'max' });
    expect(max.unsupported).toBe(false);
    expect((max.launch?.args ?? []).join(' ')).toContain('model_reasoning_effort=xhigh');
    const auto = registry.resolveLaunchWithOverrides('codex', { effort: 'auto' });
    expect(auto.unsupported).toBe(false);
    expect((auto.launch?.args ?? []).join(' ')).not.toContain('model_reasoning_effort');
  });

  it('Antigravity：思考档换成 thought_level 下发，盖过池子默认', () => {
    const registry = defaultRegistry();
    const result = registry.resolveLaunchWithOverrides('antigravity', { effort: 'low' });
    expect(result.unsupported).toBe(false);
    expect(result.configOverrides?.['thought_level']).toBe('low');
    expect(result.configOverrides).not.toHaveProperty('effort');
  });

  it('自己读思考档的成员（风）不报「不支持」，也不下发配置', () => {
    const registry = createRegistry();
    registry.register('校验-自读', {
      label: '自读',
      command: 'node',
      args: [],
      thinking: MEMBER_THINKING_NATIVE,
    });
    const result = registry.resolveLaunchWithOverrides('校验-自读', { effort: 'high' });
    expect(result.unsupported).toBe(false);
    expect(result.configOverrides).toBeUndefined();
  });

  it('没有思考档的成员：选了具体档报「没有思考档可选」，选自动不报', () => {
    const registry = createRegistry();
    registry.register('校验-无档', { label: '无档', command: 'node', args: [] });
    const high = registry.resolveLaunchWithOverrides('校验-无档', { effort: 'high' });
    expect(high.unsupported).toBe(true);
    expect(high.message).toBe('这个成员没有思考档可选');
    expect(registry.resolveLaunchWithOverrides('校验-无档', { effort: 'auto' }).unsupported).toBe(
      false,
    );
  });
});

describe('下发前按成员报的可选值再对一次', () => {
  const effort = {
    id: 'effort',
    type: 'select',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'high', name: 'High' },
    ],
  };
  it('认得的原样发，不认得的思考档挑最接近的，一样近取低一档', () => {
    expect(fitConfigValue('effort', effort, 'high')).toBe('high');
    expect(fitConfigValue('effort', effort, 'max')).toBe('high');
    expect(fitConfigValue('effort', effort, 'medium')).toBe('low');
  });
  it('分组可选值也认；归在 thought_level 类的别名项也当思考档', () => {
    const grouped = {
      id: 'reasoning',
      category: 'thought_level',
      options: [{ group: 'g', options: [{ value: 'medium' }] }],
    };
    expect(fitConfigValue('reasoning', grouped, 'xhigh')).toBe('medium');
  });
  it('不是八档里的值挑不出来回 null；不是思考档的项原样发', () => {
    expect(fitConfigValue('effort', effort, 'turbo')).toBeNull();
    expect(fitConfigValue('model', { id: 'model', options: [{ value: 'a' }] }, 'b')).toBe('b');
  });
});

import { describe, expect, it } from 'vitest';

const { defaultRegistry } = await import('../../plugins/member-registry/registry.mjs');

describe('Antigravity 谷歌池开会话的模型配置', () => {
  it('谷歌池的 ACP 会话覆盖切到 Gemini 4 Neon 高档，不再吃 agy 设置里的默认模型', () => {
    const registry = defaultRegistry();
    const result = registry.resolveLaunchWithOverrides('antigravity', {});
    expect(result.unsupported).toBe(false);
    expect(result.ignored).toEqual([]);
    expect(result.configOverrides).toEqual({
      model: 'gemini-4-neon',
      thought_level: 'high',
    });
    // 只覆盖会话配置：启动命令仍是 agy acp，不夹带模型命令行参数。
    expect(result.launch).toEqual({ command: 'agy', args: ['acp'] });
  });

  it('两个池的默认模型各走各的：Claude 池仍是 Sonnet 5.5 中档', () => {
    const registry = defaultRegistry();
    const google = registry.resolveLaunchWithOverrides('antigravity', {});
    const claude = registry.resolveLaunchWithOverrides('antigravity-claude', {});
    expect(google.configOverrides).toEqual({
      model: 'gemini-4-neon',
      thought_level: 'high',
    });
    expect(claude.configOverrides).toEqual({
      model: 'claude-sonnet-5-5',
      thought_level: 'medium',
    });
  });

  it('本次点名的模型盖过谷歌池默认，推理档保留', () => {
    const registry = defaultRegistry();
    const result = registry.resolveLaunchWithOverrides('antigravity', {
      model: 'gemini-4-carbon',
    });
    expect(result.configOverrides).toEqual({
      model: 'gemini-4-carbon',
      thought_level: 'high',
    });
  });
});

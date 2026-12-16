import { describe, expect, it } from 'vitest';

const { resolveMentions, normalizeGroupMembers } =
  await import('../../plugins/groups/mentions.mjs');
const { createRegistry, defaultRegistry } =
  await import('../../plugins/member-registry/registry.mjs');
const { buildCliArgs: claudeCliArgs } =
  await import('../../plugins/member-claude/agent/stream-json.mjs');
const { buildLaunchArgs: codexLaunchArgs } = await import('../../plugins/member-codex/launch.mjs');

const members = [
  { id: 'm1', name: '阿强', status: '空闲', worktreeId: 'wt-1' },
  { id: 'm2', name: 'Nova', status: '忙', worktreeId: 'wt-2' },
  { id: 'm3', name: '小美', status: '离线', worktreeId: 'wt-2' },
  { id: 'm4', name: 'Beta', status: 'idle', worktreeId: 'wt-3' },
];

describe('M18 组播点名', () => {
  it('@all 只取在线成员', () => {
    const result = resolveMentions('@all 请看一下', members);
    expect(result.memberIds).toEqual(['m1', 'm2', 'm4']);
    expect(result.text).toBe('请看一下');
  });

  it('@所有人 / @全部 / @全体 等同 @all，跳过离线成员', () => {
    for (const token of ['@所有人', '@全部', '@全体']) {
      expect(resolveMentions(`${token} 请看一下`, members)).toMatchObject({
        memberIds: ['m1', 'm2', 'm4'],
        text: '请看一下',
      });
    }
  });

  it('@ClaudeCode 点到名字是「Claude Code」的成员', () => {
    const spaced = [
      { id: 'm5', name: 'Claude Code', status: '空闲', worktreeId: 'wt-5' },
      { id: 'm6', name: 'Nova', status: '忙碌', worktreeId: 'wt-6' },
    ];
    expect(resolveMentions('@claudecode 看一下', spaced)).toMatchObject({
      memberIds: ['m5'],
      text: '看一下',
    });
    expect(resolveMentions('@ClaudeCode @Nova 看一下', spaced)).toMatchObject({
      memberIds: ['m5', 'm6'],
      text: '看一下',
    });
  });

  it('@idle 只要空闲成员', () => {
    const result = resolveMentions('@idle 回一下', members);
    expect(result.memberIds).toEqual(['m1', 'm4']);
    expect(result.text).toBe('回一下');
  });

  it('中文名和大小写不敏感的英文名都能点名', () => {
    expect(resolveMentions('@阿强 开始', members)).toMatchObject({
      memberIds: ['m1'],
      text: '开始',
    });
    expect(resolveMentions('@nOvA 开始', members)).toMatchObject({
      memberIds: ['m2'],
      text: '开始',
    });
  });

  it('@worktree:x 取这个工作副本里的成员', () => {
    const result = resolveMentions('@worktree:wt-2 停一下', members);
    expect(result.memberIds).toEqual(['m2', 'm3']);
    expect(result.text).toBe('停一下');
  });

  it('混合点名去重，认不出的 @xxx 原样保留', () => {
    const result = resolveMentions('@all @idle @NOVA @worktree:wt-2 @unknown 请处理', members);
    expect(result.memberIds).toEqual(['m1', 'm2', 'm4', 'm3']);
    expect(result.text).toBe('@unknown 请处理');
  });

  it('群成员既可以是字符串也可以是带状态的记录', () => {
    expect(
      normalizeGroupMembers(['m1', { memberId: 'm9', 状态: '忙', worktreeId: 'wt-9' }]),
    ).toEqual([
      { id: 'm1', name: 'm1', status: 'idle', worktreeId: '' },
      expect.objectContaining({ id: 'm9', name: 'm9', status: 'busy', worktreeId: 'wt-9' }),
    ]);
  });
});

describe('M18 单次模型与强度覆盖', () => {
  it('Claude Code 本次覆盖走 ACP 配置项，默认起风自己的 ACP 端', () => {
    const registry = defaultRegistry();
    const adapterLaunch = registry.resolveLaunch('claude');
    expect(adapterLaunch?.command).toBe(process.execPath);
    expect(adapterLaunch?.args[0]).toMatch(/member-claude[\\/]agent[\\/]acp-agent\.mjs$/);

    const once = registry.resolveLaunchWithOverrides('claude', {
      model: 'claude-haiku-4-5',
      effort: 'high',
    });
    expect(once.unsupported).toBe(false);
    expect(once.launch).toEqual(adapterLaunch);
    expect(once.launch?.args).not.toContain('--model');
    expect(once.launch?.args).not.toContain('claude-haiku-4-5');
    expect(once.launch?.args).not.toContain('--effort');
    expect(once.launch?.args).not.toContain('high');
    expect(once.configOverrides).toEqual({
      model: 'claude-haiku-4-5',
      effort: 'high',
    });

    expect(claudeCliArgs()).not.toContain('--model');
    expect(claudeCliArgs()).not.toContain('--effort');
    const defaultLaunch = registry.resolveLaunch('claude');
    expect(defaultLaunch).toEqual(adapterLaunch);
    expect(defaultLaunch?.args).not.toContain('--model');
    expect(defaultLaunch?.args).not.toContain('--effort');
  });

  it('Codex 本次带上 -m / -c model_reasoning_effort，下一次与默认值都不带', () => {
    const registry = defaultRegistry();
    expect(registry.resolveLaunch('codex')).toBeNull();

    const once = registry.resolveLaunchWithOverrides('codex', {
      model: 'gpt-6.2-sol',
      effort: 'low',
    });
    expect(once.unsupported).toBe(false);
    expect(once.launch?.command).toBe('codex');
    expect(once.launch?.args).toContain('-m');
    expect(once.launch?.args).toContain('gpt-6.2-sol');
    expect(once.launch?.args).not.toContain('--model');
    expect(once.launch?.args).toContain('-c');
    expect(once.launch?.args).toContain('model_reasoning_effort=low');
    expect(once.configOverrides).toBeUndefined();

    expect(codexLaunchArgs()).not.toContain('-m');
    expect(codexLaunchArgs()).not.toContain('model_reasoning_effort');
    expect(registry.resolveLaunch('codex')).toBeNull();
  });

  it('不支持覆盖的成员返回提示且启动参数一个都不加', () => {
    const registry = createRegistry();
    registry.register('plain', {
      label: '普通成员',
      launch: () => ({ command: 'node', args: ['plain.mjs'] }),
    });
    const result = registry.resolveLaunchWithOverrides('plain', {
      model: 'whatever',
      effort: 'high',
    });
    expect(result.unsupported).toBe(true);
    // 模型和思考档都没法照办：两样一起说，不只说模型（G7 思考档按成员映射后分开报）。
    expect(result.message).toBe('这个成员不支持单设模型，也没有思考档可选');
    expect(result.launch?.args).toEqual(['plain.mjs']);
    expect(result.launch?.args).not.toContain('-m');
    expect(result.launch?.args).not.toContain('--effort');
    expect(result.launch?.args).not.toContain('model_reasoning_effort');
  });
});

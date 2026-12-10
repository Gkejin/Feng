import { describe, expect, it } from 'vitest';

const { createRegistry, defaultRegistry, fakeMemberLaunch, sharedRegistry } =
  await import('../../plugins/member-registry/registry.mjs');
const { visibleMembers } = await import('../../plugins/member-registry/server/index.mjs');

describe('成员注册表最小版', () => {
  it('默认注册表含两个真成员与 M5 假成员', () => {
    const registry = defaultRegistry();
    expect(registry.has('claude')).toBe(true);
    expect(registry.has('codex')).toBe(true);
    expect(registry.has('fake')).toBe(true);
    expect(registry.has('fake-member')).toBe(true);
    const ids = registry.list().map((member) => member.id);
    expect(ids).toEqual([
      'claude',
      'codex',
      'antigravity',
      'antigravity-claude',
      'fake',
      'fake-member',
    ]);
  });

  it('假成员标成只给测试用：正式用时报出的名单里没有它，端到端换假成员时才有', () => {
    const registry = defaultRegistry();
    expect(registry.get('fake')?.testOnly).toBe(true);
    expect(registry.get('claude')?.testOnly).toBeUndefined();
    expect(visibleMembers(registry, {}).map((member: { id: string }) => member.id)).toEqual([
      'claude',
      'codex',
      'antigravity',
      'antigravity-claude',
    ]);
    expect(
      visibleMembers(registry, { FENG_E2E_FAKE_MEMBERS: '1' }).map(
        (member: { id: string }) => member.id,
      ),
    ).toEqual(['claude', 'codex', 'antigravity', 'antigravity-claude', 'fake', 'fake-member']);
  });

  it('真成员带启动参数与体检能力，不执行真实命令', () => {
    const registry = defaultRegistry();
    const claude = registry.get('claude');
    const codex = registry.get('codex');
    expect(registry.resolveLaunch('claude')?.args[0]).toMatch(
      /member-claude[\\/]agent[\\/]acp-agent\.mjs$/,
    );
    expect(claude?.buildAuthStatusArgs?.()).toEqual(['auth', 'status']);
    expect(codex?.buildLaunchArgs?.()).toContain('exec');
    expect(codex?.buildAuthStatusArgs?.()).toEqual(['login', 'status']);
    expect(registry.resolveLaunch('antigravity')).toMatchObject({ command: 'agy', args: ['acp'] });
  });

  it('Claude 的 sessionMeta 透传 allowSubSessions', () => {
    const registry = defaultRegistry();
    const sessionMeta = registry.get('claude')?.sessionMeta as
      ((options?: Record<string, unknown>) => unknown) | undefined;

    expect(sessionMeta).toBeTypeOf('function');
    const allowed = sessionMeta?.({ allowSubSessions: true });
    expect(allowed).toEqual({ claudeCode: {} });
    expect(sessionMeta?.({ allowSubSessions: false })).toEqual({
      claudeCode: { disallowedTools: ['Task', 'Agent'] },
    });
  });

  it('可以注册与查询自有成员', () => {
    const registry = createRegistry();
    expect(registry.get('自定义')).toBeNull();
    registry.register('自定义', { label: '测试成员', buildLaunchArgs: () => ['--x'] });
    expect(registry.has('自定义')).toBe(true);
    expect(registry.get('自定义')?.label).toBe('测试成员');
    expect(registry.list()).toEqual([{ id: '自定义', label: '测试成员' }]);
  });

  it('假成员启动参数指向 M5 假成员脚本，Claude Code 默认起风自己的 ACP 端', () => {
    const registry = defaultRegistry();
    const fake = fakeMemberLaunch();
    expect(
      fake.args.some((arg: string) => arg.includes('fake-agent') && arg.endsWith('index.mjs')),
    ).toBe(true);
    expect(registry.resolveLaunch('fake-member')?.args).toEqual(fake.args);
    const claudeLaunch = registry.resolveLaunch('claude');
    expect(claudeLaunch?.command).toBe(process.execPath);
    expect(claudeLaunch?.args[0]).toMatch(/member-claude[\\/]agent[\\/]acp-agent\.mjs$/);
    expect(registry.resolveLaunch('codex')).toBeNull();
    expect(sharedRegistry.resolveLaunch('fake')).not.toBeNull();
  });
  it('Antigravity 分谷歌和 Claude 两个池：两池开会话各切自己的模型，点名的模型盖过默认', () => {
    const registry = defaultRegistry();
    expect(registry.get('antigravity')?.label).toBe('Antigravity（谷歌）');
    expect(registry.get('antigravity-claude')?.label).toBe('Antigravity（Claude）');
    expect(registry.resolveLaunchWithOverrides('antigravity', {})).toMatchObject({
      launch: { command: 'agy', args: ['acp'] },
      configOverrides: { model: 'gemini-4-neon', thought_level: 'high' },
    });
    expect(registry.resolveLaunchWithOverrides('antigravity-claude', {})).toMatchObject({
      launch: { command: 'agy', args: ['acp'] },
      configOverrides: { model: 'claude-sonnet-5-5', thought_level: 'medium' },
    });
    expect(
      registry.resolveLaunchWithOverrides('antigravity-claude', { model: 'claude-opus-5-5' })
        .configOverrides,
    ).toEqual({ model: 'claude-opus-5-5', thought_level: 'medium' });
    expect(
      registry.resolveLaunchWithOverrides('antigravity', { model: 'gemini-4-hydrogen' })
        .configOverrides,
    ).toEqual({ model: 'gemini-4-hydrogen', thought_level: 'high' });
  });
});

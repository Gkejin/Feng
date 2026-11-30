import { describe, expect, it } from 'vitest';
const { MEMBER_ID, buildMemberLaunch } = await import('../../plugins/member-claude/launch.mjs');
const { buildCliArgs } = await import('../../plugins/member-claude/agent/stream-json.mjs');

describe('M11 Claude Code 启动配置', () => {
  it('加 --setting-sources project,local 且不读用户全局设置', () => {
    const args = buildCliArgs();
    expect(args).toContain('--setting-sources');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('project,local');
    expect(args.filter((arg: string) => arg === 'user' || arg === 'global')).toEqual([]);
  });

  it('环境变量关掉自动记忆', () => {
    expect(buildMemberLaunch().env).toMatchObject({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
  });

  it('保留无界面模式参数与续接参数', () => {
    const args = buildCliArgs({ sessionId: 'm11-session', resume: true });
    expect(args).toContain('--print');
    expect(args).toContain('--resume');
    expect(args).toContain('m11-session');
    expect(MEMBER_ID).toBe('claude');
  });
});

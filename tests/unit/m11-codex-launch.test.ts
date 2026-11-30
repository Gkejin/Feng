import { describe, expect, it } from 'vitest';
const { MEMBER_ID, buildLaunchArgs, buildLaunchEnv } =
  await import('../../plugins/member-codex/launch.mjs');

describe('M11 Codex 启动配置', () => {
  it('记忆文本经 -c developer_instructions=... 注入', () => {
    const text = '—— 以下是任务正文 ——\n把 M11 做完';
    const args = buildLaunchArgs({ developerInstructions: text });
    expect(args).toContain('-c');
    expect(args[args.indexOf('-c') + 1]).toBe(`developer_instructions=${text}`);
  });

  it('没给记忆文本时不加注入参数', () => {
    const args = buildLaunchArgs();
    expect(args).not.toContain('-c');
  });

  it('保留 exec resume 与其他参数', () => {
    const args = buildLaunchArgs({ sessionId: 'm11-session', developerInstructions: 'hi' });
    expect(args.slice(0, 3)).toEqual(['exec', 'resume', 'm11-session']);
    expect(args).toContain('--json');
    expect(MEMBER_ID).toBe('codex');
    expect(buildLaunchEnv()).toEqual({});
  });
});

import { describe, expect, it, vi } from 'vitest';

const {
  MEMBER_ID,
  buildLaunchArgs,
  buildAuthStatusArgs,
  parseAuthStatus,
  checkAuth,
  parseQuota,
  checkQuota,
} = await import('../../plugins/member-codex/launch.mjs');

describe('member-codex 启动参数', () => {
  it('headless 参数按官方文档拼装', () => {
    const args = buildLaunchArgs();
    expect(args).toContain('exec');
    expect(args).toContain('--json');
    expect(args).toContain('--skip-git-repo-check');
  });

  it('续接走 exec resume，可选参数追加', () => {
    const args = buildLaunchArgs({
      sessionId: 'sess-9',
      model: 'gpt-5',
      sandbox: 'workspace-write',
      askForApproval: 'never',
    });
    expect(args.slice(0, 3)).toEqual(['exec', 'resume', 'sess-9']);
    expect(args).toContain('--model');
    expect(args).toContain('--sandbox');
    expect(args).toContain('--ask-for-approval');
  });
});

describe('member-codex 登录体检（假执行器）', () => {
  it('体检命令是 codex login status', () => {
    expect(buildAuthStatusArgs()).toEqual(['login', 'status']);
    expect(MEMBER_ID).toBe('codex');
  });

  it('退出码 0 且有模式文本视为已登录', () => {
    const status = parseAuthStatus('ChatGPT', 0);
    expect(status.loggedIn).toBe(true);
    expect(status.mode).toBe('ChatGPT');
  });

  it('not logged in 或退出码非 0 视为未登录', () => {
    expect(parseAuthStatus('Not logged in', 0).loggedIn).toBe(false);
    expect(parseAuthStatus('', 1).loggedIn).toBe(false);
  });

  it('checkAuth 只调用注入执行器', async () => {
    const executor = vi.fn(() => Promise.resolve({ stdout: 'ChatGPT', exitCode: 0 }));
    const status = await checkAuth(executor);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(executor).toHaveBeenCalledWith(['login', 'status']);
    expect(status.loggedIn).toBe(true);
  });
});

describe('member-codex 额度识别（假执行器）', () => {
  it('从 turn.completed 事件提取 token 用量', () => {
    const quota = parseQuota([
      { type: 'thread.started' },
      {
        type: 'turn.completed',
        usage: { input_tokens: 100, cached_input_tokens: 50, output_tokens: 25 },
      },
    ]);
    expect(quota).toMatchObject({
      found: true,
      inputTokens: 100,
      cachedInputTokens: 50,
      outputTokens: 25,
      totalTokens: 175,
    });
  });

  it('没有用量事件时 found 为假', () => {
    expect(parseQuota([{ type: 'thread.started' }]).found).toBe(false);
  });

  it('checkQuota 用假执行器完成体检与额度', async () => {
    const executor = vi.fn(() => Promise.resolve({ stdout: 'ChatGPT', exitCode: 0 }));
    const result = await checkQuota(executor, [
      { type: 'turn.completed', usage: { input_tokens: 8, output_tokens: 2 } },
    ]);
    expect(executor).toHaveBeenCalledWith(['login', 'status']);
    expect(result.auth.loggedIn).toBe(true);
    expect(result.quota.totalTokens).toBe(10);
  });
});

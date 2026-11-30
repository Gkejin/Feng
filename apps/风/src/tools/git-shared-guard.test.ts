// 共用工作区 git 守卫：拦下 reset/checkout/switch/restore/stash/clean，
// 只放行不会还原别人改动的 git 命令。集成测试用假执行后端，不碰真仓库。
import { describe, expect, it, vi } from 'vitest';
import { createBashToolDefinition } from './bash.ts';
import { checkSharedWorkspaceGitCommand, SHARED_GIT_GUARD_MESSAGE } from './git-shared-guard.ts';

describe('checkSharedWorkspaceGitCommand', () => {
  it.each([
    ['git reset', 'git reset --hard HEAD~1'],
    ['git reset 混合', 'git reset'],
    ['git checkout', 'git checkout -- src/a.ts'],
    ['git switch', 'git switch -c feature/x'],
    ['git restore', 'git restore --staged a.ts'],
    ['git stash', 'git stash pop'],
    ['git clean', 'git clean -fd'],
    ['带 -C 前缀', 'git -C "D:/workspace/feng" reset --hard'],
    ['带 -c 前缀', 'git -c core.hooksPath=/dev/null checkout -- .'],
    ['git.exe', 'git.exe reset HEAD -- a.ts'],
    ['大写', 'GIT RESET --hard'],
  ])('拦下 %s', (_label, command) => {
    expect(checkSharedWorkspaceGitCommand(command).verdict).toBe('block');
  });

  it.each([
    'git status --short',
    'git log -3',
    'git diff --stat',
    'git add -- a.ts',
    'git commit -m "msg" -- a.ts',
    'git提交.cjs --repo x --message m -- a.ts',
    'echo "git reset"',
    'grep -n "git checkout" src/a.ts',
    'node --version',
  ])('普通命令不受影响：%s', (command) => {
    expect(checkSharedWorkspaceGitCommand(command).verdict).toBe('allow');
  });

  it.each(['git stash list', 'git stash show', 'git stash show -p', 'git stash list --format=%s'])(
    '只读 stash 放行：%s',
    (command) => {
      expect(checkSharedWorkspaceGitCommand(command).verdict).toBe('allow');
    },
  );

  it.each([
    'git stash',
    'git stash pop',
    'git stash push -m x',
    'git stash clear',
    'git stash drop',
    'git stash apply',
  ])('git stash 其余用法照拦：%s', (command) => {
    expect(checkSharedWorkspaceGitCommand(command).verdict).toBe('block');
  });
});

describe('工具层集成', () => {
  it.each(['git reset --hard', 'git checkout -- .', 'git clean -fd'])(
    '拦下时不执行命令，把提示回给模型：%s',
    async (command) => {
      const exec = vi.fn(() => Promise.resolve({ exitCode: 0 }));
      const tool = createBashToolDefinition('/tmp', { operations: { exec } });
      const result = await tool.execute('call-git-block', { command }, undefined, undefined);
      expect(exec).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([{ type: 'text', text: SHARED_GIT_GUARD_MESSAGE }]);
    },
  );

  it('不会还原别人改动的命令照常执行', async () => {
    const exec = vi.fn(() => Promise.resolve({ exitCode: 0 }));
    const tool = createBashToolDefinition('/tmp', { operations: { exec } });
    const result = await tool.execute(
      'call-git-ok',
      { command: 'git status --short' },
      undefined,
      undefined,
    );
    expect(exec).toHaveBeenCalledTimes(1);
    expect(result.isError).toBeUndefined();
  });
});

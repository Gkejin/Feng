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
    ['bash -c 套壳', 'bash -c "git reset --hard"'],
    ['sh -c 套壳', 'sh -c "git reset --hard"'],
    ['powershell -Command 套壳', 'powershell -NoProfile -Command "git reset --hard"'],
    ['pwsh -c 套壳', 'pwsh -c "git checkout -- ."'],
    ['cmd /c 套壳', 'cmd /c "git clean -fd"'],
    ['双引号包子命令', 'git "reset" --hard'],
    ['单引号包子命令', "git 'reset' --hard"],
    ['引号里的全路径 git.exe', '"C:/Program Files/Git/bin/git.exe" reset --hard'],
    ['-c 定义别名', 'git -c alias.zz=reset zz --hard'],
    ['--no-pager 全局选项', 'git --no-pager reset --hard'],
    ['反斜杠续行', 'git \\\nreset --hard'],
    ['反引号续行', 'git `\nreset --hard'],
    ['^ 续行', 'git ^\nreset --hard'],
    ['第一行单独的 git stash', 'git stash\nlist'],
    ['分号后还原', 'git status; git reset'],
    ['&& 后还原', 'git status && git clean -fd'],
    ['env 套壳', 'env FOO=1 git reset --hard'],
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
    'echo git reset --hard',
    'grep -n "git checkout" src/a.ts',
    'grep -n "git reset" src/a.ts',
    'node --version',
    'git status; git log -1',
    'git stash list',
    'git stash show -p',
    'echo "$(git status)"',
  ])('普通命令不受影响：%s', (command) => {
    expect(checkSharedWorkspaceGitCommand(command).verdict).toBe('allow');
  });

  it.each(['git stash list', 'git stash show', 'git stash show -p', 'git stash list --format=%s'])(
    '只读 stash 放行：%s',
    (command) => {
      expect(checkSharedWorkspaceGitCommand(command).verdict).toBe('allow');
    },
  );

  it.each(['git -c alias.zz=stash zz list', 'git --no-pager stash show'])(
    '只读 stash 的变体放行：%s',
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

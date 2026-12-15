// 覆盖：plugins/worktrees
/**
 * 建工作副本要写几千个文件：给足时间；中途被掐断时把半截的目录和分支收掉，
 * 不留一份只有一半文件、还锁着的副本挡住后面的派活。
 */
import { describe, expect, it } from 'vitest';

const git = await import('../../plugins/worktrees/git.mjs');
const { configurePathDeps } = await import('../../plugins/worktrees/paths.mjs');

interface Run {
  readonly args: readonly string[];
  readonly timeoutMs: number | undefined;
}

function setup(addTimesOut: boolean) {
  const runs: Run[] = [];
  let added = false;
  const exec = {
    run: (_command: string, args: readonly string[], options?: { timeoutMs?: number }) => {
      runs.push({ args, timeoutMs: options?.timeoutMs });
      const line = args.join(' ');
      if (line.includes('worktree add')) {
        added = true;
        return Promise.resolve({
          code: addTimesOut ? null : 0,
          stdout: '',
          stderr: '',
          timedOut: addTimesOut,
        });
      }
      const stdout =
        line.includes('worktree list') && added
          ? 'worktree /copies/one\nHEAD abc\nbranch refs/heads/pa/one\nlocked initializing\n'
          : '';
      return Promise.resolve({ code: 0, stdout, stderr: '', timedOut: false });
    },
  };
  const fs = {
    exists: () => Promise.resolve(true),
    mkdir: () => Promise.resolve(),
    remove: () => Promise.resolve(),
    realpath: (path: string) => Promise.resolve(path),
  };
  const deps = { exec, fs, timer: { setTimeout } } as never;
  git.configureGitDeps(deps);
  configurePathDeps(deps);
  return runs;
}

const options = {
  repoPath: '/repo',
  worktreePath: '/copies/one',
  branch: 'pa/one',
  baseRef: 'abc',
};
const lines = (runs: readonly Run[]) => runs.map((run) => run.args.join(' '));

describe('建工作副本的时限和收尾', () => {
  it('给足时间，不用普通 git 命令的 30 秒', async () => {
    const runs = setup(false);
    await git.addWorktree(options);
    const add = runs.find((run) => run.args.join(' ').includes('worktree add'));
    expect(add?.timeoutMs).toBe(git.ADD_WORKTREE_TIMEOUT_MS);
    expect(git.ADD_WORKTREE_TIMEOUT_MS).toBeGreaterThanOrEqual(120_000);
    expect(lines(runs).some((line) => line.includes('worktree remove'))).toBe(false);
  });

  it('超时没建成：报错，并收掉半截的副本和分支', async () => {
    const runs = setup(true);
    await expect(git.addWorktree(options)).rejects.toThrow();
    expect(lines(runs).some((line) => line.includes('worktree remove --force --force'))).toBe(true);
    expect(lines(runs).some((line) => line.includes('branch -D pa/one'))).toBe(true);
  });
});

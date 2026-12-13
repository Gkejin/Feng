import { describe, expect, it } from 'vitest';

const { GIT_PREFIX, configureGitDeps, mergeWorktree } =
  await import('../../plugins/worktrees/git.mjs');
const { configurePathDeps } = await import('../../plugins/worktrees/paths.mjs');

interface GitResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

interface GitCall {
  readonly args: readonly string[];
}

const FAIL_STDERR = 'CONFLICT (content): merge conflict in src/app.ts';
const ABORT_STDERR = 'abort failed';
const ABORT_ERROR_FIRST_LINE = 'git 命令失败';

const noopFs = {
  mkdir: () => Promise.resolve(),
  exists: () => Promise.resolve(true),
  remove: () => Promise.resolve(),
};

/** 假 git 执行器：记录每条命令，按命令特征回放响应，不跑真 git。 */
function makeRunner(options: { mergeHead?: boolean; abortCode?: number | null }) {
  const calls: GitCall[] = [];
  const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '', timedOut: false });
  const fail = (stderr: string): GitResult => ({ code: 1, stdout: '', stderr, timedOut: false });
  const run = async (_command: string, args: readonly string[]): Promise<GitResult> => {
    await Promise.resolve();
    calls.push({ args: [...args] });
    // paths.mjs 的路径探测：认成仓库根，让带 cwd 的调用都能解析。
    if (args.includes('--show-toplevel')) {
      return ok('/fake/repo\n');
    }
    if (args.includes('symbolic-ref')) {
      return ok('main\n');
    }
    if (args.includes('--name-only')) {
      return ok('\n');
    }
    if (args.includes('MERGE_HEAD')) {
      return options.mergeHead === false ? fail('') : ok('abc123\n');
    }
    if (args.includes('rev-parse') && args.includes('HEAD')) {
      return ok('deadbeef\n');
    }
    if (args.includes('--no-ff')) {
      return fail(FAIL_STDERR);
    }
    if (args.includes('--abort')) {
      return options.abortCode === undefined || options.abortCode === null
        ? ok('')
        : fail(ABORT_STDERR);
    }
    return ok('');
  };
  return { calls, run };
}

function installRunner(runner: ReturnType<typeof makeRunner>) {
  configureGitDeps({ exec: { run: runner.run }, fs: noopFs });
  configurePathDeps({ exec: { run: runner.run } });
}

async function runMergeAndCapture(runner: ReturnType<typeof makeRunner>) {
  installRunner(runner);
  let error: unknown;
  try {
    await mergeWorktree({
      repoPath: '/fake/repo',
      targetBranch: 'main',
      branch: 'pa/merge-abort',
      taskId: 't1',
    });
  } catch (caught) {
    error = caught;
  }
  return { error, calls: runner.calls };
}

describe('merge 失败时中止半合并', () => {
  it('MERGE_HEAD 在时跑 merge --abort 收场，抛出的错带「已中止合并」且保留原错信息', async () => {
    const runner = makeRunner({ mergeHead: true });
    const { error, calls } = await runMergeAndCapture(runner);

    expect((error as Error | undefined)?.message).toContain('已中止合并');
    expect((error as Error | undefined)?.message).not.toContain('中止合并也没成功');
    expect((error as Error | undefined)?.message).toContain(FAIL_STDERR);

    const abortCalls = calls.filter((call) => call.args.includes('--abort'));
    expect(abortCalls).toHaveLength(1);
    expect(abortCalls[0]?.args).toEqual([...GIT_PREFIX, 'merge', '--abort']);

    // 收场只能发 merge --abort，不发 reset/checkout 这类别的命令。
    expect(
      calls.some((call) => call.args.includes('reset') || call.args.includes('checkout')),
    ).toBe(false);
    // 收场必须排在 merge 失败之后。
    const mergeFailIndex = calls.findIndex((call) => call.args.includes('--no-ff'));
    const abortIndex = calls.findIndex((call) => call.args.includes('--abort'));
    expect(abortIndex).toBeGreaterThan(mergeFailIndex);
  });

  it('MERGE_HEAD 不在时不跑 abort，原错照抛', async () => {
    const runner = makeRunner({ mergeHead: false });
    const { error, calls } = await runMergeAndCapture(runner);

    expect((error as Error | undefined)?.message).toContain(FAIL_STDERR);
    expect((error as Error | undefined)?.message).not.toContain('已中止合并');
    expect(calls.some((call) => call.args.includes('--abort'))).toBe(false);
  });

  it('merge --abort 自己也失败时，错误说明主仓可能还停在半合并并附中止失败原因', async () => {
    const runner = makeRunner({ mergeHead: true, abortCode: 1 });
    const { error, calls } = await runMergeAndCapture(runner);
    const message = (error as Error | undefined)?.message;

    expect(message).toContain(FAIL_STDERR);
    expect(message).toContain('中止合并也没成功');
    expect(message).not.toContain('已中止合并');
    expect(message).toContain(`中止合并也没成功，主仓可能还停在半合并：${ABORT_ERROR_FIRST_LINE}`);
    expect(calls.filter((call) => call.args.includes('--abort'))).toHaveLength(1);
  });
});

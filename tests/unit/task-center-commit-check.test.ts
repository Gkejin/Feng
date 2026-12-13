import { describe, expect, it } from 'vitest';

interface GitResult {
  ok: boolean;
  out: string;
}

interface CommitCheckResult {
  reason: string;
  verified: boolean;
  files: { status: string; path: string }[];
}

type RunGit = (dir: string, args: string[]) => Promise<GitResult | null>;

interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

interface ExecCapability {
  run: (
    command: string,
    args: readonly string[],
    options?: { readonly timeoutMs?: number },
  ) => Promise<ExecResult>;
}

interface CommitCheckModule {
  checkCommits: (
    task: Record<string, unknown>,
    hashes: string[],
    summary: string,
    runGit: RunGit,
  ) => Promise<CommitCheckResult>;
  runGitWith: (exec: ExecCapability | null) => RunGit;
  decodeGitPath: (raw: string) => string;
}

const moduleUrl = new URL('../../plugins/task-board/server/commit-check.mjs', import.meta.url).href;
const { checkCommits, decodeGitPath, runGitWith } = (await import(
  moduleUrl
)) as unknown as CommitCheckModule;

const dir = 'D:/工作副本';

function task(extra: Record<string, unknown> = {}) {
  return { repoPath: dir, writeScope: ['src/login'], ...extra };
}

/** 假 runGit：把命令和目录记下来，按回调给出结果；断言问题解决后的返回值。 */
function fakeRunGit(reply: (args: string[]) => GitResult | null): RunGit {
  const calls: { dir: string; args: string[] }[] = [];
  const runGit: RunGit = (runDir, args) => {
    calls.push({ dir: runDir, args: [...args] });
    return Promise.resolve(reply(args));
  };
  return Object.assign(runGit, { calls });
}

describe('任务中心：异步核提交号（checkCommits 经 runGit 跑 git）', () => {
  it('提交号在仓库里不存在：退回并点名该号，verified 为真', async () => {
    const runGit = fakeRunGit((args) => {
      if (args[0] === 'rev-parse') return { ok: true, out: '' };
      return { ok: false, out: '' };
    });
    const result = await checkCommits(task(), ['a3f9c21'], '改好了', runGit);
    expect(result.verified).toBe(true);
    expect(result.reason).toContain('提交号 a3f9c21 在仓库里不存在');
    expect(result.reason).toContain('贴 git log -1 原文重交');
    expect(result.files).toEqual([]);
  });

  it('提交号真但改了写范围以外的文件：退回点名是哪号改了哪个文件', async () => {
    const runGit = fakeRunGit((args) => {
      if (args[0] === 'rev-parse') return { ok: true, out: '' };
      if (args[0] === 'cat-file') return { ok: true, out: 'commit' };
      return { ok: true, out: 'M\tdocs/说明.md' };
    });
    const result = await checkCommits(task(), ['bbbbbbb'], '改好了', runGit);
    expect(result.verified).toBe(true);
    expect(result.reason).toContain('写范围以外');
    expect(result.reason).toContain('bbbbbbb 改了 docs/说明.md');
    expect(result.files).toEqual([{ status: 'M', path: 'docs/说明.md' }]);
  });

  it('要改文件的件写着做完却没提交号：退回让贴 git log -1 原文', async () => {
    const runGit = fakeRunGit(() => ({ ok: true, out: '' }));
    const result = await checkCommits(task(), [], '做完了，都好了', runGit);
    expect(result.verified).toBe(true);
    expect(result.reason).toBe('交回写了做完，却没写提交号：贴 git log -1 原文重交');
    expect(result.files).toEqual([]);
  });

  it('仓库位置不是能读的工作副本（git 问不出来）：核不了放行，不误拒', async () => {
    const runGit = fakeRunGit(() => null);
    const result = await checkCommits(task(), ['a3f9c21'], '改好了', runGit);
    expect(result.reason).toBe('');
    expect(result.verified).toBe(false);
    expect(result.files).toEqual([]);
  });

  it('核真过程中 git 突然问不出来（cat-file 返回 null）：判核不了放行，不带退回原因', async () => {
    const runGit = fakeRunGit((args) => (args[0] === 'rev-parse' ? { ok: true, out: '' } : null));
    const result = await checkCommits(task(), ['a3f9c21'], '改好了', runGit);
    expect(result.reason).toBe('');
    expect(result.verified).toBe(false);
    expect(result.files).toEqual([]);
  });

  it('核过：提交号存在、改动都在写范围里，files 带文件及状态', async () => {
    const runGit = fakeRunGit((args) => {
      if (args[0] === 'rev-parse') return { ok: true, out: '' };
      if (args[0] === 'cat-file') return { ok: true, out: 'commit' };
      return { ok: true, out: 'M\tsrc/login/a.ts\nM\tsrc/login/b.ts' };
    });
    const result = await checkCommits(task(), ['aaaaaaa'], '改好了', runGit);
    expect(result.reason).toBe('');
    expect(result.verified).toBe(true);
    expect(result.files).toEqual([
      { status: 'M', path: 'src/login/a.ts' },
      { status: 'M', path: 'src/login/b.ts' },
    ]);
  });

  it('仓库前缀要削掉：show 报仓库根相对路径，files 里只留写范围里的相对路径', async () => {
    const runGit = fakeRunGit((args) => {
      if (args[0] === 'rev-parse') return { ok: true, out: 'work/' };
      if (args[0] === 'cat-file') return { ok: true, out: 'commit' };
      return { ok: true, out: 'M\twork/src/login/a.ts' };
    });
    const result = await checkCommits(task(), ['aaaaaaa'], '改好了', runGit);
    expect(result.verified).toBe(true);
    expect(result.reason).toBe('');
    expect(result.files).toEqual([{ status: 'M', path: 'src/login/a.ts' }]);
  });

  it('假 runGit 延迟 200 毫秒时：setTimeout(0) 先回调，核对确是异步跑 git', async () => {
    const order: string[] = [];
    const runGit: RunGit = async (_runDir, args) => {
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          order.push('git');
          resolve();
        }, 200);
      });
      if (args[0] === 'rev-parse') return { ok: true, out: '' };
      if (args[0] === 'cat-file') return { ok: true, out: 'commit' };
      return { ok: true, out: 'M\tsrc/login/a.ts' };
    };
    const checking = checkCommits(task(), ['aaaaaaa'], '改好了', runGit).then((value) => {
      order.push('done');
      return value;
    });
    const timer = new Promise<void>((resolve) => {
      setTimeout(() => {
        order.push('timer');
        resolve();
      }, 0);
    });
    const result = await Promise.all([checking, timer]);
    expect(result[0].files).toEqual([{ status: 'M', path: 'src/login/a.ts' }]);
    expect(order).toEqual(['timer', 'git', 'git', 'git', 'done']);
  });
});

describe('任务中心：runGitWith 用基座执行器跑 git', () => {
  it('exec 为空：返回 null（按核不了放行）', async () => {
    expect(await runGitWith(null)(dir, ['rev-parse', '--show-prefix'])).toBeNull();
    expect(
      await runGitWith({ run: null } as unknown as ExecCapability)(dir, ['rev-parse']),
    ).toBeNull();
  });

  it('超时：返回 null，不当成提交号不存在', async () => {
    const exec: ExecCapability = {
      run: () => Promise.resolve({ code: null, stdout: '', stderr: '', timedOut: true }),
    };
    expect(await runGitWith(exec)(dir, ['cat-file', '-t', 'a3f9c21'])).toBeNull();
  });

  it('起不来（exec.run 抛错）：返回 null', async () => {
    const exec: ExecCapability = {
      run: () => Promise.reject(new Error('起不来')),
    };
    expect(await runGitWith(exec)(dir, ['rev-parse'])).toBeNull();
  });

  it('跑成功：按 git -C 目录的形态调执行器，返回 ok/out', async () => {
    const calls: {
      command: string;
      args: string[];
      options: { readonly timeoutMs?: number };
    }[] = [];
    const exec: ExecCapability = {
      run: (command, args, options = {}) => {
        calls.push({ command, args: [...args], options });
        return Promise.resolve({ code: 0, stdout: '  前缀\n', stderr: '', timedOut: false });
      },
    };
    const runGit = runGitWith(exec);
    expect(await runGit(dir, ['rev-parse', '--show-prefix'])).toEqual({ ok: true, out: '前缀' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe('git');
    expect(calls[0]?.args).toEqual(['-C', dir, 'rev-parse', '--show-prefix']);
    expect(calls[0]?.options.timeoutMs).toBe(5000);
  });

  it('命令非零退出：返回 ok 为假，out 照带', async () => {
    const exec: ExecCapability = {
      run: () => Promise.resolve({ code: 128, stdout: '', stderr: '不是仓库', timedOut: false }),
    };
    expect(await runGitWith(exec)(dir, ['rev-parse'])).toEqual({ ok: false, out: '' });
  });

  it('经 runGitWith 的执行器也能核过：全链走基座 exec 形态', async () => {
    const exec: ExecCapability = {
      run: (command, args) => {
        if (command !== 'git' || args[1] !== dir) {
          return Promise.resolve({ code: 1, stdout: '', stderr: '命令不对', timedOut: false });
        }
        if (args[2] === 'rev-parse')
          return Promise.resolve({ code: 0, stdout: '', stderr: '', timedOut: false });
        if (args[2] === 'cat-file')
          return Promise.resolve({ code: 0, stdout: 'commit', stderr: '', timedOut: false });
        return Promise.resolve({
          code: 0,
          stdout: 'M\tsrc/login/a.ts',
          stderr: '',
          timedOut: false,
        });
      },
    };
    const result = await checkCommits(task(), ['aaaaaaa'], '改好了', runGitWith(exec));
    expect(result.reason).toBe('');
    expect(result.verified).toBe(true);
    expect(result.files).toEqual([{ status: 'M', path: 'src/login/a.ts' }]);
  });

  it('git 把中文路径写成八进制转义时还原成原文', () => {
    expect(decodeGitPath('"docs/\\350\\257\\264\\346\\230\\216.md"')).toBe('docs/说明.md');
    expect(decodeGitPath('docs/说明.md')).toBe('docs/说明.md');
  });
});

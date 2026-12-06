import { describe, expect, it } from 'vitest';
import { lineDiffCounts, toUndoItem } from './undo.mjs';
import { configureGitDeps, mergeWorktree, previewMerge, runGitWithStatus } from './git.mjs';
import { configurePathDeps } from './paths.mjs';
import { expireDeadlineOf, formatStaleCopyNotice, planStaleCopyCleanup } from './server/index.mjs';

const base = {
  id: 'undo-1',
  worktreeId: 'wt-1',
  taskId: 'task-1',
  memberId: '陈默',
  path: 'D:/copy/src/a.ts',
  relativePath: 'src/a.ts',
  risk: 'danger',
  state: 'available',
  reason: '',
  createdAt: 1,
  deadline: 2,
  undoneAt: null,
} as const;

/** 只关心行数，其余字段按一条可用的撤销记录补齐。 */
function makeItem(
  kind: 'create' | 'overwrite' | 'delete',
  beforeText: string | null,
  afterText: string,
) {
  return toUndoItem({
    ...base,
    kind,
    beforeText,
    afterText,
    beforeHash: beforeText === null ? null : 'before-hash',
    afterHash: 'after-hash',
  });
}

describe('工作副本撤销条目的增删行数', () => {
  it('覆盖时改一行算一增一删', () => {
    const item = makeItem('overwrite', 'a\nb\nc\n', 'a\nB\nc\n');
    expect(item['added']).toBe(1);
    expect(item['removed']).toBe(1);
  });

  it('新建三行文件只算新增', () => {
    const item = makeItem('create', null, 'x\ny\nz\n');
    expect(item['added']).toBe(3);
    expect(item['removed']).toBe(0);
  });

  it('删除两行文件只算删除', () => {
    const item = makeItem('delete', 'a\nb\n', '');
    expect(item['added']).toBe(0);
    expect(item['removed']).toBe(2);
  });

  it('二进制文件不写行数', () => {
    const item = makeItem('overwrite', 'a\u0000b\n', 'a\u0000c\n');
    expect(item['added']).toBeUndefined();
    expect(item['removed']).toBeUndefined();
  });

  it('超过 2MB 的文件不写行数', () => {
    const big = `${'x'.repeat(1024 * 1024 + 1)}\n`.repeat(2);
    expect(lineDiffCounts(big, big)).toBeNull();
    const item = makeItem('overwrite', big, big);
    expect(item['added']).toBeUndefined();
    expect(item['removed']).toBeUndefined();
  });

  it('公共前后缀不重复计数，CRLF 与 LF 的同一行不算改动', () => {
    expect(lineDiffCounts('a\r\nb\r\nc\r\n', 'a\nb\nc\n')).toEqual({ added: 0, removed: 0 });
    expect(lineDiffCounts('a\nb\nc\nd\n', 'a\nc\nd\n')).toEqual({ added: 0, removed: 1 });
    expect(lineDiffCounts('', 'a\nb\n')).toEqual({ added: 2, removed: 0 });
    expect(lineDiffCounts('a\nb\n', 'a\nb\n')).toEqual({ added: 0, removed: 0 });
  });
});

const DAY_MS = 24 * 60 * 60 * 1000;

interface GitResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

/** 用假的 exec/timer 驱动 git 模块；timer 立即回调，锁重试不用真等 15 秒。 */
function setupGit(respond: (args: readonly string[]) => GitResult, waits: number[] = []) {
  const calls: string[][] = [];
  const removed: { path: string; options?: unknown }[] = [];
  const exec = {
    run: (_command: string, args: readonly string[]) => {
      calls.push([...args]);
      const result = respond(args);
      return Promise.resolve({
        code: result.code,
        stdout: result.stdout,
        stderr: result.stderr,
        timedOut: result.timedOut ?? false,
      });
    },
  };
  configurePathDeps({ exec });
  configureGitDeps({
    exec,
    fs: {
      mkdir: () => Promise.resolve(),
      exists: () => Promise.resolve(true),
      remove: (path: string, options?: unknown) => {
        removed.push({ path, options });
        return Promise.resolve();
      },
    },
    timer: {
      setTimeout: (cb: () => void, ms: number) => {
        waits.push(ms);
        cb();
        return { dispose: () => undefined };
      },
      setInterval: () => ({ dispose: () => undefined }),
    },
  });
  return { calls, removed };
}

describe('合并前预演与拒绝条件', () => {
  it('预演有冲突时列出冲突文件，不合回', async () => {
    const { calls } = setupGit((args) => {
      if (args.includes('merge-tree')) {
        return { code: 1, stdout: 'tree-hash\nconflict/a.ts\nconflict/b.ts\n', stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    });
    const preview = await previewMerge('/repo', 'main', 'pa/task-1');
    expect(preview.clean).toBe(false);
    expect(preview.conflicts).toEqual(['conflict/a.ts', 'conflict/b.ts']);
    // 预演只读，不触发真合并
    expect(calls.some((call) => call.includes('merge'))).toBe(false);
  });

  it('要并回的文件在主仓有未提交改动时拒绝合并', async () => {
    const { calls } = setupGit((args) => {
      if (args.includes('symbolic-ref')) return { code: 0, stdout: 'main\n', stderr: '' };
      // 主线...分支 列出这次要动的文件
      if (args.includes('diff')) return { code: 0, stdout: 'touched.ts\n', stderr: '' };
      if (args.includes('status')) return { code: 0, stdout: ' M touched.ts\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    });
    await expect(
      mergeWorktree({ repoPath: '/repo', targetBranch: 'main', branch: 'pa/task-1', taskId: 't1' }),
    ).rejects.toThrow(/没存进版本记录/);
    expect(calls.some((call) => call.includes('merge'))).toBe(false);
  });

  it('别的文件脏、要动的文件干净时照常合并', async () => {
    const { calls } = setupGit((args) => {
      if (args.includes('symbolic-ref')) return { code: 0, stdout: 'main\n', stderr: '' };
      if (args.includes('diff')) return { code: 0, stdout: 'touched.ts\n', stderr: '' };
      // status 带了路径过滤（-- touched.ts），只回这些路径的状态：干净
      if (args.includes('status')) return { code: 0, stdout: '', stderr: '' };
      if (args.includes('rev-parse')) return { code: 0, stdout: 'head-1\n', stderr: '' };
      if (args.includes('merge')) return { code: 0, stdout: '', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    });
    const result = await mergeWorktree({
      repoPath: '/repo',
      targetBranch: 'main',
      branch: 'pa/task-1',
      taskId: 't1',
    });
    // 真合并命令跑到了
    expect(calls.some((call) => call.includes('merge'))).toBe(true);
    expect(result.preMergeHead).toBe('head-1');
    // status 被路径过滤限制在要动的文件上，不按整仓判脏
    const statusCall = calls.find((call) => call.includes('status'));
    expect(statusCall).toContain('--');
    expect(statusCall).toContain('touched.ts');
  });

  it('主仓当前分支不是派活分支时拒绝合并', async () => {
    const { calls } = setupGit((args) => {
      if (args.includes('symbolic-ref')) return { code: 0, stdout: 'dev\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    });
    await expect(
      mergeWorktree({ repoPath: '/repo', targetBranch: 'main', branch: 'pa/task-1', taskId: 't1' }),
    ).rejects.toThrow(/不是原项目要并回的分支/);
    expect(calls.some((call) => call.includes('merge'))).toBe(false);
  });
});

describe('锁冲突重试', () => {
  it('每 15 秒重试，最长 10 分钟，只等锁不删锁', async () => {
    const waits: number[] = [];
    let attempts = 0;
    const { removed } = setupGit(() => {
      attempts += 1;
      return {
        code: 1,
        stdout: '',
        stderr: 'fatal: could not get lock .git/index.lock',
        timedOut: false,
      };
    }, waits);
    const result = await runGitWithStatus(['merge', '--no-ff', 'pa/task-1']);
    expect(result.code).toBe(1);
    // 15 秒 × 40 次 = 10 分钟上限，最后一次也等满后再停
    expect(waits).toHaveLength(40);
    expect(waits.every((ms) => ms === 15_000)).toBe(true);
    expect(attempts).toBe(41);
    expect(removed).toHaveLength(0);
  });
});

describe('合并后 24 小时自动清理', () => {
  it('按合并时间加一天算到期', () => {
    const mergedAt = 1_000_000;
    expect(expireDeadlineOf({ mergedAt, undoDeadline: mergedAt + DAY_MS }, null)).toBe(
      mergedAt + DAY_MS,
    );
  });

  it('没写合并时间时用任务的合并时间', () => {
    expect(expireDeadlineOf({ mergedAt: null }, { at: 500 })).toBe(500 + DAY_MS);
  });

  it('都没有时用登记时间', () => {
    expect(expireDeadlineOf({ mergedAt: null, createdAt: 300 }, null)).toBe(300 + DAY_MS);
  });
});

describe('启动时清理旧副本', () => {
  const tasks = [
    { id: 'center-t425', status: 'accepted' },
    { id: 'center-t500', status: 'cancelled' },
    { id: 'center-t600', status: 'claimed' },
    { id: 'center-t700', status: 'accepted', merge: { status: 'merged' } },
  ];
  const rows = [
    { id: 'w1', taskId: 'center-t425', branch: 'pa/center-t425', status: 'active' },
    { id: 'w2', taskId: 'center-t500', branch: 'pa/center-t500', status: 'active' },
    { id: 'w3', taskId: 'center-t600', branch: 'pa/center-t600', status: 'active' },
    { id: 'w4', taskId: 'center-t700', branch: 'pa/center-t700', status: 'active' },
  ];

  it('已通过或作废且分支没有新提交的旧副本启动时被清', async () => {
    const plan = await planStaleCopyCleanup(rows, tasks, () => false);
    expect(plan.clean.map((row) => row.taskId)).toEqual(['center-t425', 'center-t500']);
    expect(plan.keep).toEqual([]);
  });

  it('有新提交的留着并提醒，未完成和已并回的不动', async () => {
    const plan = await planStaleCopyCleanup(rows, tasks, (row) => row.taskId === 'center-t425');
    expect(plan.clean.map((row) => row.taskId)).toEqual(['center-t500']);
    expect(plan.keep).toEqual([{ taskId: 'center-t425', branch: 'pa/center-t425' }]);
    const notice = formatStaleCopyNotice(plan.keep, plan.clean.length);
    expect(notice).toContain('center-t425');
    expect(notice).toContain('pa/center-t425');
    expect(notice).toContain('已清掉 1 个');
  });

  it('分支提交查不出来时保守不清，列为留着', async () => {
    const plan = await planStaleCopyCleanup(rows, tasks, () => {
      throw new Error('git 查不出来');
    });
    expect(plan.clean).toEqual([]);
    expect(plan.keep.map((item) => item.taskId)).toEqual(['center-t425', 'center-t500']);
  });
});

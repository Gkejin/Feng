import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { WORKTREES_STATE_EVENT, type WorktreeRecord } from '../../packages/contracts/src/index';
import { createWorktreeStore, openStore, type Store } from '../../packages/store/src/index';
import { removeTempDirSync } from './helpers/remove-temp-dir';

const { configureGitDeps, runGitWithStatus, STARTUP_LOCK_RETRY, withGitLockRetry } =
  await import('../../plugins/worktrees/git.mjs');
const { default: applyWorktreesPlugin, whenStartupReconciled } =
  await import('../../plugins/worktrees/server/index.mjs');

const DAY_MS = 24 * 60 * 60 * 1000;
const LOCK_STDERR =
  "fatal: Unable to create '/repo/.git/index.lock': File exists.\nAnother git process seems to be running in this repository";

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

const root = fileURLToPath(new URL('../../', import.meta.url));
const migrationsDir = join(root, 'packages/store/migrations');
const temporaryDirs: string[] = [];
const openedStores: Store[] = [];

afterEach(() => {
  for (const store of openedStores.splice(0)) {
    store.close();
  }
  for (const dir of temporaryDirs.splice(0)) {
    removeTempDirSync(dir);
  }
});

function scratchDir(label: string): string {
  const dir = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}wt-lock-${label}-`),
  );
  temporaryDirs.push(dir);
  return dir;
}

const fs = {
  mkdir: (path: string) => {
    mkdirSync(path, { recursive: true });
    return Promise.resolve();
  },
  exists: (path: string) => Promise.resolve(existsSync(path)),
  list: (path: string) => Promise.resolve(readdirSync(path)),
  remove: (path: string) => {
    rmSync(path, { recursive: true, force: true });
    return Promise.resolve();
  },
  realpath: (path: string) => Promise.resolve(realpathSync.native(path)),
  linkDirectory: () => Promise.resolve(),
};

/** 等锁用的定时器：记下每次要等多久，立刻放行，不真等。 */
function recordingTimer() {
  const delays: number[] = [];
  return {
    delays,
    setTimeout: (callback: () => void, ms: number) => {
      delays.push(ms);
      callback();
      return { dispose: () => undefined };
    },
    setInterval: () => ({ dispose: () => undefined }),
  };
}

const lockResult = (): RunResult => ({
  code: 128,
  stdout: '',
  stderr: LOCK_STDERR,
  timedOut: false,
});

describe('git 锁重试口径', () => {
  it('启动对账的口径里撞锁当场放弃：只跑一次、不等', async () => {
    const timer = recordingTimer();
    let runs = 0;
    configureGitDeps({
      exec: {
        run: () => {
          runs += 1;
          return Promise.resolve(lockResult());
        },
      },
      fs,
      timer,
    });

    const result = await withGitLockRetry(STARTUP_LOCK_RETRY, () =>
      runGitWithStatus(['worktree', 'prune']),
    );

    expect(result.code).toBe(128);
    expect(runs).toBe(1);
    expect(timer.delays).toEqual([]);
  });

  it('常规调用保留长重试：15 秒一次，累计最多 10 分钟', async () => {
    const timer = recordingTimer();
    let runs = 0;
    configureGitDeps({
      exec: {
        run: () => {
          runs += 1;
          return Promise.resolve(lockResult());
        },
      },
      fs,
      timer,
    });

    await runGitWithStatus(['worktree', 'prune']);

    expect(timer.delays.length).toBe(40);
    expect(new Set(timer.delays)).toEqual(new Set([15_000]));
    expect(timer.delays.reduce((sum, ms) => sum + ms, 0)).toBe(10 * 60 * 1000);
    expect(runs).toBe(41);
  });

  it('圈外同时在跑的调用不受启动口径影响', async () => {
    const timer = recordingTimer();
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    configureGitDeps({
      exec: {
        run: async (_command: string, args: readonly string[]) => {
          if (args.includes('startup-probe')) {
            await gate;
          }
          return lockResult();
        },
      },
      fs,
      timer,
    });

    const startup = withGitLockRetry(STARTUP_LOCK_RETRY, () => runGitWithStatus(['startup-probe']));
    await runGitWithStatus(['user-op']);
    release();
    await startup;

    // 用户那条照样按 15 秒等满 40 次；启动那条一次都没等。
    expect(timer.delays.length).toBe(40);
  });

  it('单次调用自己传的重试选项仍优先于圈定的口径', async () => {
    const timer = recordingTimer();
    configureGitDeps({
      exec: { run: () => Promise.resolve(lockResult()) },
      fs,
      timer,
    });

    await withGitLockRetry(STARTUP_LOCK_RETRY, () =>
      runGitWithStatus(['merge'], { lockRetryIntervalMs: 5, lockRetryMaxMs: 10 }),
    );

    expect(timer.delays).toEqual([5, 5]);
  });
});

function makeStore() {
  const scratch = scratchDir('store');
  const store = openStore(join(scratch, 'settings.db'), migrationsDir);
  openedStores.push(store);
  return createWorktreeStore(store);
}

function record(taskId: string, dataDir: string, status: 'active' | 'merged'): WorktreeRecord {
  const deadline = Date.now() - DAY_MS;
  return {
    id: `wt-${taskId}`,
    taskId,
    memberId: 'coder',
    repoPath: '/repo',
    worktreePath: join(dataDir, '工作副本', taskId),
    branch: `pa/${taskId}`,
    baseRef: 'HEAD',
    allowedPaths: ['src/**'],
    status,
    createdAt: deadline - DAY_MS,
    mergedCommit: status === 'merged' ? 'merged-commit' : null,
    preMergeHead: status === 'merged' ? 'pre-merge-head' : null,
    mergedAt: status === 'merged' ? deadline - DAY_MS : null,
    undoDeadline: status === 'merged' ? deadline : null,
  };
}

describe('工作副本启动对账遇锁', () => {
  it('对账撞 .git/index.lock 时插件 10 秒内装载完，对账在后台撞锁即放弃，之后的用户操作仍长等', async () => {
    const scratch = scratchDir('data');
    const dataDir = join(scratch, 'data');
    mkdirSync(join(dataDir, '工作副本', 'old-task'), { recursive: true });
    mkdirSync(join(dataDir, '工作副本', 'live-task'), { recursive: true });
    const worktrees = makeStore();
    // 过了撤回期的 merged 副本：启动时要跑 git 去删，正好撞上锁。
    worktrees.insert(record('old-task', dataDir, 'merged'));
    worktrees.insert(record('live-task', dataDir, 'active'));

    const timer = recordingTimer();
    let releaseFirst = (): void => undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let gitCalls = 0;
    const exec = {
      run: async (command: string): Promise<RunResult> => {
        if (command !== 'git') {
          return { code: 1, stdout: '', stderr: 'unexpected', timedOut: false };
        }
        gitCalls += 1;
        // 第一条 git 卡住不回：装载不能等它。
        if (gitCalls === 1) {
          await firstGate;
        }
        return lockResult();
      },
    };
    const events: { event: string; payload: Record<string, unknown> }[] = [];
    const handlers = new Map<string, (payload: unknown) => unknown>();
    const cleanups: (() => void)[] = [];
    const ctx: Record<string, unknown> = {
      'worktrees:store': worktrees,
      fs: () => fs,
      on: (event: string, handler: (payload: unknown) => unknown) => {
        handlers.set(event, handler);
        return () => undefined;
      },
      emit: (event: string, payload: Record<string, unknown>) => {
        events.push({ event, payload });
      },
      effect: (run: () => unknown) => {
        const cleanup = run();
        if (typeof cleanup === 'function') cleanups.push(cleanup as () => void);
        return cleanup;
      },
    };
    const resources = {
      dataDir,
      exec,
      timer,
      file: {
        open: () => Promise.resolve({ write: () => Promise.resolve(), dispose: () => undefined }),
      },
    };
    const ops = () =>
      events
        .filter((item) => item.event === WORKTREES_STATE_EVENT)
        .map((item) => (item.payload['state'] as { op: string }).op);

    const started = Date.now();
    await applyWorktreesPlugin(ctx, resources);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(ops()).toContain('ready');

    // 对账还卡着时用户发来的命令排在它后面，不和它抢 git。
    const command = handlers.get('worktrees/command');
    expect(command).toBeDefined();
    const pendingState = command?.({ op: 'state' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(ops()).not.toContain('state');

    releaseFirst();
    await whenStartupReconciled(ctx);
    await pendingState;
    expect(ops()).toContain('state');
    // 对账整段撞锁都没等：一次 15 秒都没排。
    expect(timer.delays).toEqual([]);
    // 撞锁没删干净的登记留着，下次启动或到期定时器再清。
    expect(worktrees.getById('wt-old-task')).not.toBeNull();

    // 对账之后用户手动删副本，撞锁仍按 15 秒一次的长重试等。
    await command?.({ op: 'remove', id: 'wt-live-task' });
    expect(timer.delays.length).toBeGreaterThan(0);
    expect(timer.delays.every((ms) => ms === 15_000)).toBe(true);

    for (const cleanup of cleanups.splice(0)) cleanup();
  });
});

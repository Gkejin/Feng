import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WORKTREES_STATE_EVENT, type WorktreeRecord } from '../../packages/contracts/src/index';
import { createWorktreeStore, openStore, type Store } from '../../packages/store/src/index';
import { removeTempDirSync } from './helpers/remove-temp-dir';

const { configureGitDeps } = await import('../../plugins/worktrees/git.mjs');
const { configurePathDeps } = await import('../../plugins/worktrees/paths.mjs');
const { configureStateDeps } = await import('../../plugins/worktrees/state.mjs');
const { default: applyWorktreesPlugin, whenStartupReconciled } =
  await import('../../plugins/worktrees/server/index.mjs');

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

interface RunOptions {
  cwd?: string;
}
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

function makeStore() {
  const scratch = mkdtempSync(join(tmpdir(), 'pa-wt-expire-store-'));
  temporaryDirs.push(scratch);
  const store = openStore(join(scratch, 'settings.db'), migrationsDir);
  openedStores.push(store);
  return createWorktreeStore(store);
}

function makeDataDir(...names: string[]) {
  const scratch = mkdtempSync(join(tmpdir(), 'pa-wt-expire-data-'));
  temporaryDirs.push(scratch);
  const dataDir = join(scratch, 'data');
  mkdirSync(dataDir, { recursive: true });
  for (const name of names) {
    const directory = join(dataDir, '工作副本', name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'src.ts'), 'export const ok = true;\n');
  }
  return dataDir;
}

function activeRecord(id: string, worktreePath: string, createdAt: number): WorktreeRecord {
  return {
    id: `wt-${id}`,
    taskId: id,
    memberId: 'coder',
    repoPath: join(tmpdir(), 'pa-wt-expire-repo'),
    worktreePath,
    branch: `pa/${id}`,
    baseRef: 'HEAD',
    allowedPaths: ['src/**'],
    status: 'active',
    createdAt,
    mergedCommit: null,
    preMergeHead: null,
    mergedAt: null,
    undoDeadline: null,
  };
}

function mergedRecord(id: string, worktreePath: string, deadline: number): WorktreeRecord {
  return {
    id: `wt-${id}`,
    taskId: id,
    memberId: 'coder',
    repoPath: join(tmpdir(), 'pa-wt-expire-repo'),
    worktreePath,
    branch: `pa/${id}`,
    baseRef: 'HEAD',
    allowedPaths: ['src/**'],
    status: 'merged',
    createdAt: deadline - DAY_MS,
    mergedCommit: 'merged-commit',
    preMergeHead: 'pre-merge-head',
    mergedAt: deadline - DAY_MS,
    undoDeadline: deadline,
  };
}

function makeTimer() {
  const callbacks: (() => void)[] = [];
  let disposed = 0;
  let intervalMs = -1;
  return {
    setInterval: (callback: () => void, ms: number) => {
      callbacks.push(callback);
      intervalMs = ms;
      return {
        dispose: () => {
          disposed += 1;
        },
      };
    },
    setTimeout: (callback: () => void) => {
      callback();
      return { dispose: () => undefined };
    },
    tick: () => {
      if (disposed > 0) return;
      for (const callback of [...callbacks]) callback();
    },
    intervalMs: () => intervalMs,
    disposed: () => disposed,
  };
}

async function applyPlugin(options: {
  worktrees: ReturnType<typeof makeStore>;
  dataDir: string;
  timer: ReturnType<typeof makeTimer>;
  failRemove?: () => boolean;
  /** 让 `git worktree list --porcelain` 列出这个工作树，删副本时才走 `git worktree remove`（failRemove 挂在这一步）。 */
  worktreeListPath?: string;
  /** 让 `git branch -D <分支>` 像真 git 那样报分支不存在（副本早删掉时就是这样）。 */
  missingBranch?: string;
  center?: { view: () => { tasks: readonly unknown[] } };
  /** `git worktree move` 照真 git 那样把目录挪过去；不给就报挪不动，副本照老办法整份删。 */
  moveWorks?: boolean;
}) {
  const { worktrees, dataDir, timer } = options;
  const fs = {
    mkdir: (path: string) => {
      mkdirSync(path, { recursive: true });
      return Promise.resolve();
    },
    exists: (path: string) => Promise.resolve(existsSync(path)),
    list: (path: string) => Promise.resolve(readdirSync(path)),
    readText: (path: string) => Promise.resolve(readFileSync(path, 'utf8')),
    remove: (path: string) => {
      rmSync(path, { recursive: true, force: true });
      return Promise.resolve();
    },
    realpath: (path: string) => Promise.resolve(realpathSync.native(path)),
    linkDirectory: (path: string, target: string) => {
      mkdirSync(dirname(path), { recursive: true });
      symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
      return Promise.resolve();
    },
  };
  const calls: string[][] = [];
  const exec = {
    run: (_command: string, args: string[], runOptions?: RunOptions): Promise<RunResult> => {
      calls.push([...args]);
      if (
        args.includes('rev-parse') &&
        args.includes('--show-toplevel') &&
        runOptions?.cwd !== undefined
      ) {
        return Promise.resolve({
          code: 0,
          stdout: `${runOptions.cwd}\n`,
          stderr: '',
          timedOut: false,
        });
      }
      if (
        options.worktreeListPath !== undefined &&
        args.includes('worktree') &&
        args.includes('list')
      ) {
        return Promise.resolve({
          code: 0,
          stdout: `worktree ${options.worktreeListPath}\nHEAD 0000000\nbranch refs/heads/pa/work\n`,
          stderr: '',
          timedOut: false,
        });
      }
      if (args.includes('worktree') && args.includes('move')) {
        if (options.moveWorks !== true) {
          return Promise.resolve({ code: 1, stdout: '', stderr: '模拟挪不动', timedOut: false });
        }
        const [from, to] = args.slice(-2) as [string, string];
        mkdirSync(dirname(to), { recursive: true });
        renameSync(from, to);
        return Promise.resolve({ code: 0, stdout: '', stderr: '', timedOut: false });
      }
      if (options.failRemove?.() === true && args.includes('worktree') && args.includes('remove')) {
        return Promise.resolve({
          code: 1,
          stdout: '',
          stderr: '模拟删除失败',
          timedOut: false,
        });
      }
      if (
        options.missingBranch !== undefined &&
        args.includes('branch') &&
        args.includes('-D') &&
        args.includes(options.missingBranch)
      ) {
        return Promise.resolve({
          code: 1,
          stdout: '',
          stderr: `error: branch '${options.missingBranch}' not found.`,
          timedOut: false,
        });
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '', timedOut: false });
    },
  };
  configureGitDeps({ exec, fs });
  configurePathDeps({ exec, fs });
  configureStateDeps({ exists: fs.exists });

  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const cleanups: (() => void)[] = [];
  const ctx: Record<string, unknown> = {
    'worktrees:store': worktrees,
    ...(options.center === undefined ? {} : { 'task-board:center': options.center }),
    fs: () => fs,
    on: () => () => undefined,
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
  await applyWorktreesPlugin(ctx, resources);
  // 启动对账改在后台跑、不挡装载：等它跑完再看结果。
  await whenStartupReconciled(ctx);
  const states = () =>
    events
      .filter((item) => item.event === WORKTREES_STATE_EVENT)
      .map(
        (item) =>
          item.payload['state'] as {
            op: string;
            errors: readonly string[];
            notice?: string;
          },
      );
  return {
    calls,
    states,
    unload: () => {
      for (const cleanup of cleanups.splice(0)) cleanup();
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const store of openedStores.splice(0)) store.close();
  for (const dir of temporaryDirs.splice(0)) removeTempDirSync(dir);
});

describe('工作副本撤销期到期自动删除', () => {
  it('过了截止的 merged 副本在启动时删掉，登记清掉，源仓库 prune', async () => {
    const dataDir = makeDataDir('expired-task');
    const worktrees = makeStore();
    const directory = join(dataDir, '工作副本', 'expired-task');
    const row = mergedRecord('expired-task', directory, Date.now() - 1000);
    worktrees.insert(row);
    const timer = makeTimer();

    const { calls, states } = await applyPlugin({ worktrees, dataDir, timer });

    expect(existsSync(directory)).toBe(false);
    expect(worktrees.getById(row.id)).toBeNull();
    expect(timer.intervalMs()).toBe(HOUR_MS);
    const expire = states().find((item) => item.op === 'expire');
    expect(expire?.errors).toEqual([]);
    expect(expire?.notice).toContain('已自动清掉 1 个');
    const prunes = calls.filter((args) => args.includes('worktree') && args.includes('prune'));
    expect(prunes.length).toBeGreaterThan(0);
  });

  it('登记停在 active 但任务中心那件已合并、过了撤销期的副本被删', async () => {
    const now = Date.now();
    const dataDir = makeDataDir('task-merged-task');
    const worktrees = makeStore();
    const directory = join(dataDir, '工作副本', 'task-merged-task');
    const row = activeRecord('task-merged-task', directory, now - 5 * DAY_MS);
    worktrees.insert(row);
    const timer = makeTimer();
    const center = {
      view: () => ({
        tasks: [{ id: 'task-merged-task', merge: { status: 'merged', at: now - 2 * DAY_MS } }],
      }),
    };

    const { states } = await applyPlugin({ worktrees, dataDir, timer, center });

    expect(existsSync(directory)).toBe(false);
    expect(worktrees.getById(row.id)).toBeNull();
    const expire = states().find((item) => item.op === 'expire');
    expect(expire?.errors).toEqual([]);
    expect(expire?.notice).toContain('已自动清掉 1 个');
  });

  it('登记停在 active、任务中心那件还没合并的不动', async () => {
    const now = Date.now();
    const dataDir = makeDataDir('task-active-task');
    const worktrees = makeStore();
    const directory = join(dataDir, '工作副本', 'task-active-task');
    const row = activeRecord('task-active-task', directory, now - 5 * DAY_MS);
    worktrees.insert(row);
    const timer = makeTimer();
    const center = {
      view: () => ({ tasks: [{ id: 'task-active-task', merge: null }] }),
    };

    const { states, unload } = await applyPlugin({ worktrees, dataDir, timer, center });
    timer.tick();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(existsSync(join(directory, 'src.ts'))).toBe(true);
    expect(worktrees.getById(row.id)).not.toBeNull();
    expect(states().some((item) => item.op === 'expire')).toBe(false);
    unload();
  });

  it('没过截止的 merged 副本启动时和检查时都不动', async () => {
    const dataDir = makeDataDir('fresh-task');
    const worktrees = makeStore();
    const directory = join(dataDir, '工作副本', 'fresh-task');
    const row = mergedRecord('fresh-task', directory, Date.now() + HOUR_MS);
    worktrees.insert(row);
    const timer = makeTimer();

    const { calls, states, unload } = await applyPlugin({ worktrees, dataDir, timer });
    timer.tick();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(existsSync(join(directory, 'src.ts'))).toBe(true);
    expect(worktrees.getById(row.id)).not.toBeNull();
    expect(calls.some((args) => args.includes('worktree') && args.includes('remove'))).toBe(false);
    expect(states().some((item) => item.op === 'expire')).toBe(false);
    unload();
  });

  it('删不掉时记下原因并留着登记，下一次检查重试并删成功', async () => {
    const now = Date.UTC(2026, 11, 4, 12, 0, 0);
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const dataDir = makeDataDir('retry-task');
    const worktrees = makeStore();
    const directory = join(dataDir, '工作副本', 'retry-task');
    const row = mergedRecord('retry-task', directory, now + 1000);
    worktrees.insert(row);
    const timer = makeTimer();
    let failRemove = true;
    const { calls, states, unload } = await applyPlugin({
      worktrees,
      dataDir,
      timer,
      failRemove: () => failRemove,
      worktreeListPath: directory,
    });

    vi.spyOn(Date, 'now').mockReturnValue(now + 2000);
    timer.tick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(worktrees.getById(row.id)).not.toBeNull();
    const failed = states()
      .filter((item) => item.op === 'expire')
      .at(-1);
    expect(failed?.errors.join('\n')).toContain('模拟删除失败');
    expect(failed?.errors.join('\n')).toContain('下次再试');

    failRemove = false;
    timer.tick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(existsSync(directory)).toBe(false);
    expect(worktrees.getById(row.id)).toBeNull();
    expect(
      calls.filter((args) => args.includes('worktree') && args.includes('remove')).length,
    ).toBe(2);
    unload();
  });

  it('登记 taskId 带 center- 前缀，任务中心那件已通过并合并、过了撤销期的副本被删', async () => {
    const now = Date.now();
    const dataDir = makeDataDir('center-t1');
    const worktrees = makeStore();
    const directory = join(dataDir, '工作副本', 'center-t1');
    const row = activeRecord('center-t1', directory, now - 5 * DAY_MS);
    worktrees.insert(row);
    const timer = makeTimer();
    const center = {
      view: () => ({
        tasks: [
          { id: 't1', status: 'accepted', merge: { status: 'merged', at: now - 2 * DAY_MS } },
        ],
      }),
    };

    const { states } = await applyPlugin({ worktrees, dataDir, timer, center });

    expect(existsSync(directory)).toBe(false);
    expect(worktrees.getById(row.id)).toBeNull();
    const expire = states().find((item) => item.op === 'expire');
    expect(expire?.errors).toEqual([]);
    expect(expire?.notice).toContain('已自动清掉 1 个');
  });

  it('登记 taskId 带 center- 前缀，任务中心那件一小时前才合并的不动', async () => {
    const now = Date.now();
    const dataDir = makeDataDir('center-t2');
    const worktrees = makeStore();
    const directory = join(dataDir, '工作副本', 'center-t2');
    const row = activeRecord('center-t2', directory, now - 5 * DAY_MS);
    worktrees.insert(row);
    const timer = makeTimer();
    const center = {
      view: () => ({
        tasks: [{ id: 't2', status: 'accepted', merge: { status: 'merged', at: now - HOUR_MS } }],
      }),
    };

    const { states, unload } = await applyPlugin({ worktrees, dataDir, timer, center });
    timer.tick();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(existsSync(join(directory, 'src.ts'))).toBe(true);
    expect(worktrees.getById(row.id)).not.toBeNull();
    expect(states().some((item) => item.op === 'expire')).toBe(false);
    unload();
  });

  it('登记已 merged、目录和 git 登记都不在了：清登记、不报删除失败', async () => {
    const dataDir = makeDataDir();
    const worktrees = makeStore();
    const directory = join(dataDir, '工作副本', 'gone-task');
    const row = mergedRecord('gone-task', directory, Date.now() - 1000);
    worktrees.insert(row);
    const timer = makeTimer();

    const { calls, states } = await applyPlugin({
      worktrees,
      dataDir,
      timer,
      missingBranch: 'pa/gone-task',
    });

    expect(worktrees.getById(row.id)).toBeNull();
    expect(states().find((item) => item.op === 'expire')?.errors).toEqual([]);
    expect(
      calls.some(
        (args) => args.includes('branch') && args.includes('-D') && args.includes('pa/gone-task'),
      ),
    ).toBe(true);
  });

  it('插件卸载后定时器释放，再触发也不删副本', async () => {
    const dataDir = makeDataDir('unloaded-task');
    const worktrees = makeStore();
    const directory = join(dataDir, '工作副本', 'unloaded-task');
    const row = mergedRecord('unloaded-task', directory, Date.now() + HOUR_MS);
    worktrees.insert(row);
    const timer = makeTimer();
    const { calls, unload } = await applyPlugin({ worktrees, dataDir, timer });

    worktrees.updateMerge(row.id, { undoDeadline: Date.now() - 1000 });
    unload();
    timer.tick();

    expect(timer.disposed()).toBe(1);
    expect(existsSync(join(directory, 'src.ts'))).toBe(true);
    expect(worktrees.getById(row.id)).not.toBeNull();
    expect(calls.some((args) => args.includes('worktree') && args.includes('remove'))).toBe(false);
  });

  it('过了撤回期的副本洗干净挪进空闲目录留给下一件，不删；登记清掉、原分支删掉', async () => {
    const dataDir = makeDataDir('parked-task');
    const worktrees = makeStore();
    const directory = join(dataDir, '工作副本', 'parked-task');
    const row = mergedRecord('parked-task', directory, Date.now() - 1000);
    worktrees.insert(row);
    const timer = makeTimer();

    const { calls, states } = await applyPlugin({ worktrees, dataDir, timer, moveWorks: true });

    expect(existsSync(directory)).toBe(false);
    const idle = readdirSync(join(dataDir, '工作副本-空闲'));
    expect(idle).toHaveLength(1);
    expect(existsSync(join(dataDir, '工作副本-空闲', idle[0] ?? '', 'src.ts'))).toBe(true);
    expect(worktrees.getById(row.id)).toBeNull();
    expect(calls.some((args) => args.includes('remove') && args.includes('worktree'))).toBe(false);
    expect(calls.some((args) => args.includes('-D') && args.includes('pa/parked-task'))).toBe(true);
    expect(states().find((item) => item.op === 'expire')?.errors).toEqual([]);
  });

  it('空闲副本超过上限收最旧的，留下最新的几份', async () => {
    const dataDir = makeDataDir('newest-task');
    const idleRoot = join(dataDir, '工作副本-空闲');
    const old = ['000000000000001-001', '000000000000002-001', '000000000000003-001'];
    for (const name of old) mkdirSync(join(idleRoot, name), { recursive: true });
    const worktrees = makeStore();
    const directory = join(dataDir, '工作副本', 'newest-task');
    worktrees.insert(mergedRecord('newest-task', directory, Date.now() - 1000));
    const timer = makeTimer();

    await applyPlugin({ worktrees, dataDir, timer, moveWorks: true });

    const left = readdirSync(idleRoot).sort();
    expect(left).toHaveLength(3);
    expect(left).not.toContain(old[0]);
    expect(left).toContain(old[2]);
  });
});

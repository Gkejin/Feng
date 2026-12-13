import { execFile, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { WORKTREES_STATE_EVENT, type WorktreeRecord } from '../../packages/contracts/src/index';
import { createWorktreeStore, openStore, type Store } from '../../packages/store/src/index';
import { removeTempDirSync } from './helpers/remove-temp-dir';

const { configureGitDeps, listWorktrees, parseWorktreeList } =
  await import('../../plugins/worktrees/git.mjs');
const { configurePathDeps } = await import('../../plugins/worktrees/paths.mjs');
const { configureStateDeps } = await import('../../plugins/worktrees/state.mjs');
const { pruneDeadInitializingWorktrees } =
  await import('../../plugins/worktrees/dead-registrations.mjs');
const { default: applyWorktreesPlugin, whenStartupReconciled } =
  await import('../../plugins/worktrees/server/index.mjs');

const execFileAsync = promisify(execFile);
/** 真跑系统 git：死登记是 git 自己的 .git/worktrees 状态，用假 exec 验不出 prune 跳不跳锁。 */
const realExec = {
  run: async (
    command: string,
    args: readonly string[],
    options: { cwd?: string; timeoutMs?: number } = {},
  ) => {
    try {
      const result = await execFileAsync(command, [...args], {
        cwd: options.cwd,
        env: process.env,
        timeout: options.timeoutMs ?? 30_000,
        windowsHide: true,
      });
      return {
        code: 0,
        stdout: String(result.stdout),
        stderr: String(result.stderr),
        timedOut: false,
      };
    } catch (error) {
      const failure = error as NodeJS.ErrnoException & {
        stdout?: string | Buffer;
        stderr?: string | Buffer;
        killed?: boolean;
      };
      return {
        code: typeof failure.code === 'number' ? failure.code : null,
        stdout: String(failure.stdout ?? ''),
        stderr: String(failure.stderr ?? failure.message ?? ''),
        timedOut: failure.killed === true,
      };
    }
  },
};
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

function setup() {
  configureGitDeps({ exec: realExec, fs });
  configurePathDeps({ exec: realExec, fs });
  configureStateDeps({ exists: fs.exists });
  const scratch = realpathSync.native(
    mkdtempSync(join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}wt-dead-`)),
  );
  temporaryDirs.push(scratch);
  const repoPath = join(scratch, 'repo');
  mkdirSync(repoPath);
  execFileSync('git', ['init', '-q', repoPath]);
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: repoPath });
  writeFileSync(join(repoPath, 'README.md'), '# 测试仓库\n');
  execFileSync('git', ['add', '.'], { cwd: repoPath });
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'],
    { cwd: repoPath },
  );
  const dataDir = join(scratch, 'data');
  const copiesRoot = join(dataDir, '工作副本');
  mkdirSync(copiesRoot, { recursive: true });
  return { scratch, repoPath, dataDir, copiesRoot };
}

/** 建一份真副本，再按需要改锁、删目录，模拟 `git worktree add` 半路被杀等情形。 */
function addCopy(
  repoPath: string,
  path: string,
  options: { lockReason?: string; removeDir?: boolean },
) {
  const name = path.split(/[\\/]/).at(-1) ?? '';
  execFileSync('git', ['worktree', 'add', '-q', '-b', `pa/${name}`, path, 'HEAD'], {
    cwd: repoPath,
  });
  if (options.lockReason !== undefined) {
    execFileSync('git', ['worktree', 'lock', '--reason', options.lockReason, path], {
      cwd: repoPath,
    });
  }
  if (options.removeDir === true) {
    rmSync(path, { recursive: true, force: true });
  }
}

/** Windows 上 git 回的是 C:/… 正斜杠写法：统一成本机写法、按大小写不敏感比。 */
function samePath(path: string): string {
  const normalized = resolve(path);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function listedPaths(repoPath: string): string[] {
  const output = execFileSync('git', ['worktree', 'list', '--porcelain'], {
    cwd: repoPath,
    encoding: 'utf8',
  });
  return parseWorktreeList(output).map((entry) => samePath(entry.path));
}

describe('启动对账清 initializing 锁死的死登记', () => {
  it('解析 porcelain 时带上锁定原因', () => {
    const entries = parseWorktreeList(
      [
        'worktree /repo',
        'HEAD abc',
        'branch refs/heads/main',
        '',
        'worktree /data/工作副本/a',
        'HEAD abc',
        'branch refs/heads/pa/a',
        'locked initializing',
        '',
        'worktree /data/工作副本/b',
        'HEAD abc',
        'detached',
        'locked',
        '',
        'worktree /data/工作副本/c',
        'HEAD abc',
        'detached',
        'locked "two\\nlines"',
      ].join('\n'),
    );
    expect(entries.map((entry) => [entry.locked, entry.lockReason])).toEqual([
      [false, ''],
      [true, 'initializing'],
      [true, ''],
      [true, 'two\nlines'],
    ]);
  });

  it('只清指向工作副本目录、目录已不在、原因是 initializing 的；目录还在或别的原因锁着的不动', async () => {
    const { repoPath, copiesRoot, scratch } = setup();
    const dead = join(copiesRoot, 'dead-task');
    const alive = join(copiesRoot, 'alive-task');
    const manual = join(copiesRoot, 'manual-task');
    const outside = join(scratch, 'elsewhere', 'outside-task');
    addCopy(repoPath, dead, { lockReason: 'initializing', removeDir: true });
    addCopy(repoPath, alive, { lockReason: 'initializing' });
    addCopy(repoPath, manual, { lockReason: '用户自己锁的', removeDir: true });
    addCopy(repoPath, outside, { lockReason: 'initializing', removeDir: true });

    // 先确认 git 自己的 prune 确实跳过锁着的死登记：这正是要修的现象。
    execFileSync('git', ['worktree', 'prune'], { cwd: repoPath });
    expect(listedPaths(repoPath)).toContain(samePath(dead));

    const result = await pruneDeadInitializingWorktrees({
      repoPaths: [repoPath, repoPath],
      roots: [copiesRoot],
      exists: fs.exists,
    });

    expect(result.errors).toEqual([]);
    expect(result.cleaned.map((item) => [item.repoPath, samePath(item.path)])).toEqual([
      [repoPath, samePath(dead)],
    ]);
    const after = listedPaths(repoPath);
    expect(after).not.toContain(samePath(dead));
    // 目录还在的：登记和锁都留着。
    expect(after).toContain(samePath(alive));
    const aliveEntry = (await listWorktrees(repoPath)).find(
      (entry) => samePath(entry.path) === samePath(alive),
    );
    expect(aliveEntry?.locked).toBe(true);
    // 别的原因锁着的、不在工作副本目录里的：一律不动。
    expect(after).toContain(samePath(manual));
    expect(after).toContain(samePath(outside));
  });

  it('判目录在不在时查不出来就当还在，不动登记', async () => {
    const { repoPath, copiesRoot } = setup();
    const dead = join(copiesRoot, 'dead-task');
    addCopy(repoPath, dead, { lockReason: 'initializing', removeDir: true });

    const result = await pruneDeadInitializingWorktrees({
      repoPaths: [repoPath],
      roots: [copiesRoot],
      exists: () => Promise.reject(new Error('读不出来')),
    });

    expect(result.cleaned).toEqual([]);
    expect(listedPaths(repoPath)).toContain(samePath(dead));
  });

  it('插件启动对账跑完后死登记没了，提示里写一行', async () => {
    const { repoPath, dataDir, copiesRoot } = setup();
    const live = join(copiesRoot, 'live-task');
    const dead = join(copiesRoot, 'dead-task');
    addCopy(repoPath, live, {});
    addCopy(repoPath, dead, { lockReason: 'initializing', removeDir: true });

    const scratchStore = mkdtempSync(join(tmpdir(), 'pa-wt-dead-store-'));
    temporaryDirs.push(scratchStore);
    const store = openStore(join(scratchStore, 'settings.db'), migrationsDir);
    openedStores.push(store);
    const worktrees = createWorktreeStore(store);
    const row: WorktreeRecord = {
      id: 'wt-live-task',
      taskId: 'live-task',
      memberId: 'coder',
      repoPath,
      worktreePath: live,
      branch: 'pa/live-task',
      baseRef: 'HEAD',
      allowedPaths: ['**'],
      status: 'active',
      createdAt: Date.now(),
      mergedCommit: null,
      preMergeHead: null,
      mergedAt: null,
      undoDeadline: null,
    };
    worktrees.insert(row);

    const events: { event: string; payload: Record<string, unknown> }[] = [];
    const ctx: Record<string, unknown> = {
      'worktrees:store': worktrees,
      fs: () => fs,
      on: () => () => undefined,
      emit: (event: string, payload: Record<string, unknown>) => {
        events.push({ event, payload });
      },
      effect: (run: () => unknown) => run(),
    };
    await applyWorktreesPlugin(ctx, {
      dataDir,
      exec: realExec,
      file: {
        open: () => Promise.resolve({ write: () => Promise.resolve(), dispose: () => undefined }),
      },
    });
    await whenStartupReconciled(ctx);

    expect(listedPaths(repoPath)).not.toContain(samePath(dead));
    expect(listedPaths(repoPath)).toContain(samePath(live));
    const reconcile = events
      .filter((item) => item.event === WORKTREES_STATE_EVENT)
      .map((item) => item.payload['state'] as { op: string; notice?: string; errors: string[] })
      .find((state) => state.op === 'reconcile');
    expect(reconcile?.errors).toEqual([]);
    expect(reconcile?.notice).toContain('1 条建副本半路中断留下的死登记');
  });
});

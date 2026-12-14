import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { removeTempDirSync } from './helpers/remove-temp-dir';
import { WORKTREES_STATE_EVENT, type WorktreeRecord } from '../../packages/contracts/src/index';
import { createWorktreeStore, openStore, type Store } from '../../packages/store/src/index';

const { configureGitDeps } = await import('../../plugins/worktrees/git.mjs');
const { configurePathDeps } = await import('../../plugins/worktrees/paths.mjs');
const { configureStateDeps } = await import('../../plugins/worktrees/state.mjs');
const { default: applyWorktreesPlugin, whenStartupReconciled } =
  await import('../../plugins/worktrees/server/index.mjs');

/** 基座 fs 作用域的最小替身：只在本机临时目录里读写，给对账用的 list/remove 都在。 */
const controlledFs = {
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
configureGitDeps({
  exec: { run: () => Promise.reject(new Error('对账不该跑 git')) },
  fs: controlledFs,
});
configurePathDeps({
  exec: { run: () => Promise.reject(new Error('对账不该跑 git')) },
  fs: controlledFs,
});
configureStateDeps({ exists: controlledFs.exists });

const root = fileURLToPath(new URL('../../', import.meta.url));
const migrationsDir = join(root, 'packages/store/migrations');
const temporaryDirs: string[] = [];
const openedStores: Store[] = [];

function makeStore(): ReturnType<typeof createWorktreeStore> {
  const scratch = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}wt-reconcile-store-`),
  );
  temporaryDirs.push(scratch);
  const store = openStore(join(scratch, 'settings.db'), migrationsDir);
  openedStores.push(store);
  return createWorktreeStore(store);
}

/** 临时数据目录里造出「工作副本」和若干副本目录，等价于应用自己留下的临时副本。 */
function makeDataDir(names: readonly string[]): string {
  const scratch = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}wt-reconcile-data-`),
  );
  temporaryDirs.push(scratch);
  const dataDir = join(scratch, 'data');
  mkdirSync(dataDir, { recursive: true });
  for (const name of names) {
    mkdirSync(join(dataDir, '工作副本', name), { recursive: true });
    writeFileSync(join(dataDir, '工作副本', name, 'src.ts'), 'export const ok = true;\n');
  }
  return dataDir;
}

function record(taskId: string, worktreePath: string): WorktreeRecord {
  return {
    id: `wt-${taskId}`,
    taskId,
    memberId: 'coder',
    repoPath: '/repo',
    worktreePath,
    branch: `pa/${taskId}`,
    baseRef: 'HEAD',
    allowedPaths: ['src/**'],
    status: 'active',
    createdAt: 1,
    mergedCommit: null,
    preMergeHead: null,
    mergedAt: null,
    undoDeadline: null,
  };
}

type WorktreeStore = ReturnType<typeof createWorktreeStore>;

async function applyPlugin(
  worktrees: WorktreeStore,
  dataDir: string,
  exec: {
    run: (
      command: string,
      args: string[],
      options: { cwd?: string },
    ) => Promise<{ code: number; stdout: string; stderr: string }>;
  } = {
    run: () => Promise.reject(new Error('对账不该跑 git')),
  },
) {
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const ctx: Record<string, unknown> = {
    'worktrees:store': worktrees,
    fs: () => controlledFs,
    on: () => () => undefined,
    emit: (event: string, payload: Record<string, unknown>) => {
      events.push({ event, payload });
    },
    effect: (run: () => void) => {
      run();
    },
  };
  const resources = {
    dataDir,
    exec,
    file: {
      open: () => Promise.resolve({ write: () => Promise.resolve(), dispose: () => undefined }),
    },
  };
  await applyWorktreesPlugin(ctx, resources);
  // 启动对账改在后台跑、不挡装载：等它跑完再看结果。
  await whenStartupReconciled(ctx);
  const states = events
    .filter((item) => item.event === WORKTREES_STATE_EVENT)
    .map(
      (item) => item.payload['state'] as { op: string; errors: readonly string[]; notice?: string },
    );
  return { states };
}

afterEach(() => {
  for (const store of openedStores.splice(0)) {
    store.close();
  }
  for (const dir of temporaryDirs.splice(0)) {
    removeTempDirSync(dir);
  }
});

describe('工作副本启动对账', () => {
  it('库里已无行的副本目录在启动时永久删除，表里还有的留着', async () => {
    const dataDir = makeDataDir(['keep-task', 'orphan-one', 'orphan-two']);
    const worktrees = makeStore();
    worktrees.insert(record('keep-task', join(dataDir, '工作副本', 'keep-task')));

    const { states } = await applyPlugin(worktrees, dataDir);

    expect(existsSync(join(dataDir, '工作副本', 'keep-task', 'src.ts'))).toBe(true);
    expect(existsSync(join(dataDir, '工作副本', 'orphan-one'))).toBe(false);
    expect(existsSync(join(dataDir, '工作副本', 'orphan-two'))).toBe(false);
    expect(readdirSync(join(dataDir, '工作副本'))).toEqual(['keep-task']);
    const reconcile = states.find((item) => item.op === 'reconcile');
    expect(reconcile?.errors).toEqual([]);
    expect(reconcile?.notice).toContain('已清掉 2 个');
    // 装载先报 ready，后台对账跑完再补一条 reconcile。
    expect(states.findIndex((item) => item.op === 'ready')).toBeLessThan(
      states.findIndex((item) => item.op === 'reconcile'),
    );
  });

  it('任务号按目录名规则换算后再比，斜杠任务号不会当成孤儿', async () => {
    // 建副本时目录名走 taskDirectory：斜杠换成短横，空格保留。
    const directory = 'm10-task one';
    const dataDir = makeDataDir([directory]);
    const worktrees = makeStore();
    worktrees.insert(record('m10/task one', join(dataDir, '工作副本', directory)));

    await applyPlugin(worktrees, dataDir);

    expect(existsSync(join(dataDir, '工作副本', directory))).toBe(true);
  });

  it('只清「工作副本」里的目录，插件数据目录下别的东西不碰', async () => {
    const dataDir = makeDataDir(['orphan-one']);
    mkdirSync(join(dataDir, '别的东西'), { recursive: true });
    writeFileSync(join(dataDir, '说明.txt'), '不动我\n');
    const worktrees = makeStore();
    // 表里留一条登记：空表按新规矩整体跳过，这里要验的是删的落点。
    worktrees.insert(record('keep-task', join(dataDir, '工作副本', 'keep-task')));

    await applyPlugin(worktrees, dataDir);

    expect(existsSync(join(dataDir, '工作副本', 'orphan-one'))).toBe(false);
    expect(existsSync(join(dataDir, '别的东西'))).toBe(true);
    expect(existsSync(join(dataDir, '说明.txt'))).toBe(true);
  });

  it('工作副本表读不出来时一个目录都不删，只发一条跳过提示', async () => {
    const dataDir = makeDataDir(['orphan-one']);
    const worktrees = makeStore();
    const broken = {
      ...worktrees,
      list: () => {
        throw new Error('settings.db 读不出来');
      },
    } as unknown as WorktreeStore;

    const { states } = await applyPlugin(broken, dataDir);

    expect(existsSync(join(dataDir, '工作副本', 'orphan-one', 'src.ts'))).toBe(true);
    const reconcile = states.find((item) => item.op === 'reconcile');
    expect(reconcile?.notice).toContain('工作副本对账跳过');
    expect(reconcile?.notice).toContain('settings.db 读不出来');
    expect(states.some((item) => item.op === 'ready')).toBe(true);
  });

  it('工作副本表一条登记都没有而磁盘上有目录时同样不删，只发提示', async () => {
    const dataDir = makeDataDir(['orphan-one', 'orphan-two']);
    const worktrees = makeStore();

    const { states } = await applyPlugin(worktrees, dataDir);

    expect(existsSync(join(dataDir, '工作副本', 'orphan-one'))).toBe(true);
    expect(existsSync(join(dataDir, '工作副本', 'orphan-two'))).toBe(true);
    expect(readdirSync(join(dataDir, '工作副本'))).toEqual(['orphan-one', 'orphan-two']);
    const reconcile = states.find((item) => item.op === 'reconcile');
    expect(reconcile?.errors).toEqual([]);
    expect(reconcile?.notice).toContain('工作副本对账跳过');
    expect(states.some((item) => item.op === 'ready')).toBe(true);
  });

  it('删掉的目录是 git 副本时，按 .git 指到的源仓库去重各跑一次 git worktree prune', async () => {
    const dataDir = makeDataDir(['keep-task', 'orphan-one', 'orphan-two']);
    const scratch = mkdtempSync(
      join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}wt-reconcile-repo-`),
    );
    temporaryDirs.push(scratch);
    const repo = join(scratch, '原项目');
    // 两个孤儿目录指着同一个源仓库：删完只该 prune 一次。
    for (const name of ['orphan-one', 'orphan-two']) {
      const gitDir = join(repo, '.git', 'worktrees', name);
      mkdirSync(gitDir, { recursive: true });
      writeFileSync(join(dataDir, '工作副本', name, '.git'), `gitdir: ${gitDir}\n`);
    }
    const worktrees = makeStore();
    worktrees.insert(record('keep-task', join(dataDir, '工作副本', 'keep-task')));
    const calls: { args: string[]; cwd?: string }[] = [];
    const exec = {
      run: (_command: string, args: string[], options: { cwd?: string }) => {
        calls.push({ args: [...args], ...(options.cwd === undefined ? {} : { cwd: options.cwd }) });
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      },
    };

    const { states } = await applyPlugin(worktrees, dataDir, exec);

    expect(existsSync(join(dataDir, '工作副本', 'orphan-one'))).toBe(false);
    expect(existsSync(join(dataDir, '工作副本', 'orphan-two'))).toBe(false);
    expect(existsSync(join(dataDir, '工作副本', 'keep-task', 'src.ts'))).toBe(true);
    const prunes = calls.filter(
      (call) => call.args.includes('worktree') && call.args.includes('prune'),
    );
    expect(prunes).toHaveLength(1);
    expect(resolve(prunes[0]?.cwd ?? '')).toBe(resolve(repo));
    expect(states.find((item) => item.op === 'reconcile')?.errors).toEqual([]);
  });

  it('删掉的目录对应 pa/ 分支已并进主分支时，分支跟目录一起删掉', async () => {
    const dataDir = makeDataDir(['keep-task', 'orphan-one']);
    const scratch = mkdtempSync(
      join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}wt-reconcile-merged-`),
    );
    temporaryDirs.push(scratch);
    const repo = join(scratch, '原项目');
    const gitDir = join(repo, '.git', 'worktrees', 'orphan-one');
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(dataDir, '工作副本', 'orphan-one', '.git'), `gitdir: ${gitDir}\n`);
    const worktrees = makeStore();
    worktrees.insert(record('keep-task', join(dataDir, '工作副本', 'keep-task')));
    const calls: { args: string[]; cwd?: string }[] = [];
    const exec = {
      run: (_command: string, args: string[], options: { cwd?: string }) => {
        calls.push({ args: [...args], ...(options.cwd === undefined ? {} : { cwd: options.cwd }) });
        const line = args.join(' ');
        // 源仓库里有 pa/orphan-one，主分支是 main，且 pa/orphan-one 已经是 main 的祖先。
        if (line.includes('for-each-ref')) {
          return Promise.resolve({ code: 0, stdout: 'main\npa/orphan-one\n', stderr: '' });
        }
        if (line.includes('symbolic-ref')) {
          return Promise.resolve({ code: 0, stdout: 'main\n', stderr: '' });
        }
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      },
    };

    const { states } = await applyPlugin(worktrees, dataDir, exec);

    expect(existsSync(join(dataDir, '工作副本', 'orphan-one'))).toBe(false);
    const branchDeletes = calls.filter(
      (call) => call.args.includes('branch') && call.args.includes('-d'),
    );
    expect(branchDeletes).toHaveLength(1);
    expect(branchDeletes[0]?.args).toContain('pa/orphan-one');
    expect(resolve(branchDeletes[0]?.cwd ?? '')).toBe(resolve(repo));
    expect(states.find((item) => item.op === 'reconcile')?.errors).toEqual([]);
  });

  it('删掉的目录对应 pa/ 分支还没并进主分支时，分支留着并在对账结果里记一条', async () => {
    const dataDir = makeDataDir(['keep-task', 'orphan-one']);
    const scratch = mkdtempSync(
      join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}wt-reconcile-unmerged-`),
    );
    temporaryDirs.push(scratch);
    const repo = join(scratch, '原项目');
    const gitDir = join(repo, '.git', 'worktrees', 'orphan-one');
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(dataDir, '工作副本', 'orphan-one', '.git'), `gitdir: ${gitDir}\n`);
    const worktrees = makeStore();
    worktrees.insert(record('keep-task', join(dataDir, '工作副本', 'keep-task')));
    const calls: { args: string[] }[] = [];
    const exec = {
      run: (_command: string, args: string[]) => {
        calls.push({ args: [...args] });
        const line = args.join(' ');
        if (line.includes('for-each-ref')) {
          return Promise.resolve({ code: 0, stdout: 'main\npa/orphan-one\n', stderr: '' });
        }
        if (line.includes('symbolic-ref')) {
          return Promise.resolve({ code: 0, stdout: 'main\n', stderr: '' });
        }
        // merge-base --is-ancestor 不是祖先时以 1 退出。
        if (line.includes('merge-base')) {
          return Promise.resolve({ code: 1, stdout: '', stderr: '' });
        }
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      },
    };

    const { states } = await applyPlugin(worktrees, dataDir, exec);

    expect(existsSync(join(dataDir, '工作副本', 'orphan-one'))).toBe(false);
    const branchDeletes = calls.filter(
      (call) => call.args.includes('branch') && call.args.includes('-d'),
    );
    expect(branchDeletes).toEqual([]);
    expect(calls.some((call) => call.args.includes('merge-base'))).toBe(true);
    const reconcile = states.find((item) => item.op === 'reconcile');
    expect(
      reconcile?.errors.some(
        (line) => line.includes('pa/orphan-one') && line.includes('还没并进主分支'),
      ),
    ).toBe(true);
  });

  it('「工作副本」目录本来就不存在时不报错，也不发对账事件', async () => {
    const dataDir = makeDataDir([]);
    const worktrees = makeStore();

    const { states } = await applyPlugin(worktrees, dataDir);

    expect(states.some((item) => item.op === 'reconcile')).toBe(false);
    expect(states.some((item) => item.op === 'ready')).toBe(true);
  });
});

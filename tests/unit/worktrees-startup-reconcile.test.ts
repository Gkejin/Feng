import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { removeTempDirSync } from './helpers/remove-temp-dir';
import { WORKTREES_STATE_EVENT, type WorktreeRecord } from '../../packages/contracts/src/index';
import { createWorktreeStore, openStore, type Store } from '../../packages/store/src/index';

const { configureGitDeps } = await import('../../plugins/worktrees/git.mjs');
const { configurePathDeps } = await import('../../plugins/worktrees/paths.mjs');
const { configureStateDeps } = await import('../../plugins/worktrees/state.mjs');
const { default: applyWorktreesPlugin } = await import('../../plugins/worktrees/server/index.mjs');

/** 基座 fs 作用域的最小替身：只在本机临时目录里读写，给对账用的 list/remove 都在。 */
const controlledFs = {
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

async function applyPlugin(worktrees: ReturnType<typeof createWorktreeStore>, dataDir: string) {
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
    exec: { run: () => Promise.reject(new Error('对账不该跑 git')) },
    file: {
      open: () => Promise.resolve({ write: () => Promise.resolve(), dispose: () => undefined }),
    },
  };
  await applyWorktreesPlugin(ctx, resources);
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
    expect(states.at(-1)?.op).toBe('ready');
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

    await applyPlugin(worktrees, dataDir);

    expect(existsSync(join(dataDir, '工作副本', 'orphan-one'))).toBe(false);
    expect(existsSync(join(dataDir, '别的东西'))).toBe(true);
    expect(existsSync(join(dataDir, '说明.txt'))).toBe(true);
  });

  it('「工作副本」目录本来就不存在时不报错，也不发对账事件', async () => {
    const dataDir = makeDataDir([]);
    const worktrees = makeStore();

    const { states } = await applyPlugin(worktrees, dataDir);

    expect(states.some((item) => item.op === 'reconcile')).toBe(false);
    expect(states.at(-1)?.op).toBe('ready');
  });
});

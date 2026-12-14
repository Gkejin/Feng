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
import { WORKTREES_STATE_EVENT, type WorktreeRecord } from '../../packages/contracts/src/index';
import { createWorktreeStore, openStore, type Store } from '../../packages/store/src/index';
import { removeTempDirSync } from './helpers/remove-temp-dir';

const { configureGitDeps, removeWorktree } = await import('../../plugins/worktrees/git.mjs');
const { configurePathDeps } = await import('../../plugins/worktrees/paths.mjs');
const { configureStateDeps } = await import('../../plugins/worktrees/state.mjs');
const { findHijackedDependencyLinks, prepareWorktreeRemoval, unlinkWorktreeLinks } =
  await import('../../plugins/worktrees/deps-guard.mjs');
const { default: applyWorktreesPlugin, whenStartupReconciled } =
  await import('../../plugins/worktrees/server/index.mjs');

const LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir';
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

/** 基座 ctx.fs 的最小替身：只在临时目录里读写；remove 照真接口默认 recursive=true、force=false。 */
const fs = {
  mkdir: (path: string) => {
    mkdirSync(path, { recursive: true });
    return Promise.resolve();
  },
  exists: (path: string) => Promise.resolve(existsSync(path)),
  list: (path: string) => Promise.resolve(readdirSync(path)),
  remove: (path: string, options?: { recursive?: boolean; force?: boolean }) => {
    rmSync(path, { recursive: options?.recursive ?? true, force: options?.force ?? false });
    return Promise.resolve();
  },
  realpath: (path: string) => Promise.resolve(realpathSync.native(path)),
  linkDirectory: (path: string, target: string) => {
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(realpathSync.native(target), path, LINK_TYPE);
    return Promise.resolve();
  },
};

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function link(path: string, target: string) {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path, LINK_TYPE);
}

/**
 * 模拟一次「副本里装了依赖」之后的现场（全在临时目录里，不碰真实主仓）：
 * - 主仓 repo 有根和 packages/contracts 两处 node_modules，副本 wt 里各有一条联接指回去；
 * - pnpm 照副本位置改写了主仓的链接：@feng/contracts 和 packages/contracts 下的 shared-lib 指进副本；
 * - 没被改的 @feng/store、普通依赖 left-pad 照旧在主仓里。
 */
function makeScene() {
  const scratch = realpathSync.native(
    mkdtempSync(join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}wt-deps-`)),
  );
  temporaryDirs.push(scratch);
  const repoPath = join(scratch, 'repo');
  const dataDir = join(scratch, 'data');
  const worktreePath = join(dataDir, '工作副本', 'task-1');

  write(join(repoPath, 'package.json'), '{}\n');
  write(join(repoPath, 'packages', 'contracts', 'package.json'), '{}\n');
  write(join(repoPath, 'packages', 'contracts', 'index.js'), 'main contracts\n');
  write(join(repoPath, 'packages', 'store', 'index.js'), 'main store\n');
  write(join(repoPath, 'packages', 'shared-lib', 'index.js'), 'main shared\n');
  write(join(repoPath, 'node_modules', 'left-pad', 'index.js'), 'left pad\n');
  write(join(repoPath, 'node_modules', '.pnpm', 'lock.yaml'), 'pnpm store\n');
  link(join(repoPath, 'node_modules', '@feng', 'store'), join(repoPath, 'packages', 'store'));
  mkdirSync(join(repoPath, 'packages', 'contracts', 'node_modules'), { recursive: true });

  write(join(worktreePath, 'package.json'), '{}\n');
  write(join(worktreePath, 'packages', 'contracts', 'package.json'), '{}\n');
  write(join(worktreePath, 'packages', 'contracts', 'index.js'), 'copy contracts\n');
  write(join(worktreePath, 'packages', 'shared-lib', 'index.js'), 'copy shared\n');
  // 建副本时插件链进去的两条依赖联接。
  link(join(worktreePath, 'node_modules'), join(repoPath, 'node_modules'));
  link(
    join(worktreePath, 'packages', 'contracts', 'node_modules'),
    join(repoPath, 'packages', 'contracts', 'node_modules'),
  );
  // 副本里装依赖时 pnpm 改写的主仓链接（物理上落在主仓）。
  link(
    join(repoPath, 'node_modules', '@feng', 'contracts'),
    join(worktreePath, 'packages', 'contracts'),
  );
  link(
    join(repoPath, 'packages', 'contracts', 'node_modules', 'shared-lib'),
    join(worktreePath, 'packages', 'shared-lib'),
  );
  return { scratch, repoPath, dataDir, worktreePath };
}

const directories = ['', 'packages/contracts'];

describe('收副本、删副本前护住主仓依赖', () => {
  it('找出主仓顶层和 @scope 下解析进副本的链接，没被改的不算', async () => {
    const { repoPath, worktreePath } = makeScene();

    const hijacked = await findHijackedDependencyLinks({
      fs,
      repoPath,
      worktreePath,
      directories,
    });

    expect(hijacked.map((item) => [item.directory, item.name, item.relativeTarget]).sort()).toEqual(
      [
        ['', '@feng/contracts', join('packages', 'contracts')],
        ['packages/contracts', 'shared-lib', join('packages', 'shared-lib')],
      ],
    );
  });

  it('改回主仓同名路径，再只拆副本里的链接；删完副本主仓依赖一个不少', async () => {
    const { repoPath, worktreePath } = makeScene();

    const guard = await prepareWorktreeRemoval({ fs, repoPath, worktreePath, directories });

    expect(guard.blocked).toBe(false);
    expect(guard.errors).toEqual([]);
    expect(guard.repaired.map((item) => item.name).sort()).toEqual([
      '@feng/contracts',
      'shared-lib',
    ]);
    expect(realpathSync.native(join(repoPath, 'node_modules', '@feng', 'contracts'))).toBe(
      realpathSync.native(join(repoPath, 'packages', 'contracts')),
    );
    expect(
      realpathSync.native(join(repoPath, 'packages', 'contracts', 'node_modules', 'shared-lib')),
    ).toBe(realpathSync.native(join(repoPath, 'packages', 'shared-lib')));
    // 副本里两条依赖联接只拆了链接本身。
    expect(guard.unlinked.length).toBe(2);
    expect(existsSync(join(worktreePath, 'node_modules'))).toBe(false);
    expect(existsSync(join(worktreePath, 'packages', 'contracts', 'node_modules'))).toBe(false);

    rmSync(worktreePath, { recursive: true, force: true });

    expect(existsSync(join(repoPath, 'node_modules', 'left-pad', 'index.js'))).toBe(true);
    expect(existsSync(join(repoPath, 'node_modules', '.pnpm', 'lock.yaml'))).toBe(true);
    expect(existsSync(join(repoPath, 'node_modules', '@feng', 'contracts', 'index.js'))).toBe(true);
    expect(existsSync(join(repoPath, 'node_modules', '@feng', 'store', 'index.js'))).toBe(true);
    expect(
      existsSync(join(repoPath, 'packages', 'contracts', 'node_modules', 'shared-lib', 'index.js')),
    ).toBe(true);
  });

  it('主仓里没有同名路径时不改、不拆、不删，交回改不回来的原因', async () => {
    const { repoPath, worktreePath } = makeScene();
    rmSync(join(repoPath, 'packages', 'shared-lib'), { recursive: true, force: true });

    const guard = await prepareWorktreeRemoval({ fs, repoPath, worktreePath, directories });

    expect(guard.blocked).toBe(true);
    expect(guard.errors.some((line) => line.includes('shared-lib'))).toBe(true);
    // 副本原样留着，依赖联接也没拆：删了主仓就断。
    expect(existsSync(join(worktreePath, 'node_modules', 'left-pad', 'index.js'))).toBe(true);
  });

  it('拆链接不沿链接进主仓：副本里指到主仓的链接拆掉后主仓内容原样', async () => {
    const { repoPath, worktreePath } = makeScene();

    const result = await unlinkWorktreeLinks({ fs, worktreePath });

    expect(result.errors).toEqual([]);
    expect(existsSync(join(worktreePath, 'packages', 'contracts', 'index.js'))).toBe(true);
    expect(existsSync(join(repoPath, 'node_modules', 'left-pad', 'index.js'))).toBe(true);
    expect(readdirSync(join(repoPath, 'packages', 'contracts', 'node_modules'))).toEqual([
      'shared-lib',
    ]);
  });

  it('removeWorktree 给了 guardFs 时先护依赖再删；主仓有改不回的链接就整份不删', async () => {
    const calls: string[][] = [];
    const exec = {
      run: (_command: string, args: readonly string[]) => {
        calls.push([...args]);
        if (args.includes('ls-files')) {
          return Promise.resolve({
            code: 0,
            stdout: 'package.json\0packages/contracts/package.json\0',
            stderr: '',
            timedOut: false,
          });
        }
        return Promise.resolve({ code: 0, stdout: '', stderr: '', timedOut: false });
      },
    };
    configureGitDeps({ exec, fs });
    configurePathDeps({ exec, fs });

    const ok = makeScene();
    const removed = await removeWorktree({
      repoPath: ok.repoPath,
      worktreePath: ok.worktreePath,
      fsPath: ok.worktreePath,
      branch: 'pa/task-1',
      guardFs: fs,
    });
    expect(removed.errors).toEqual([]);
    expect(removed.repaired?.length).toBe(2);
    expect(existsSync(ok.worktreePath)).toBe(false);
    expect(existsSync(join(ok.repoPath, 'node_modules', '@feng', 'contracts', 'index.js'))).toBe(
      true,
    );
    expect(existsSync(join(ok.repoPath, 'node_modules', 'left-pad', 'index.js'))).toBe(true);

    const blocked = makeScene();
    rmSync(join(blocked.repoPath, 'packages', 'shared-lib'), { recursive: true, force: true });
    calls.length = 0;
    const kept = await removeWorktree({
      repoPath: blocked.repoPath,
      worktreePath: blocked.worktreePath,
      fsPath: blocked.worktreePath,
      branch: 'pa/task-1',
      guardFs: fs,
    });
    expect(kept.errors.map((error) => error.step)).toEqual(['保护原项目依赖']);
    expect(existsSync(blocked.worktreePath)).toBe(true);
    // 挡下来之后一条删副本的 git 都没跑。
    expect(calls.some((args) => args.includes('remove'))).toBe(false);
  });

  it('删副本命令走完整插件：主仓链接改回、发提示、给任务留提醒', async () => {
    const { repoPath, dataDir, worktreePath } = makeScene();
    const exec = {
      run: (_command: string, args: readonly string[]) => {
        if (args.includes('ls-files')) {
          return Promise.resolve({
            code: 0,
            stdout: 'package.json\0packages/contracts/package.json\0',
            stderr: '',
            timedOut: false,
          });
        }
        return Promise.resolve({ code: 0, stdout: '', stderr: '', timedOut: false });
      },
    };
    configureGitDeps({ exec, fs });
    configurePathDeps({ exec, fs });
    configureStateDeps({ exists: fs.exists });

    const scratchStore = mkdtempSync(join(tmpdir(), 'pa-wt-deps-store-'));
    temporaryDirs.push(scratchStore);
    const store = openStore(join(scratchStore, 'settings.db'), migrationsDir);
    openedStores.push(store);
    const worktrees = createWorktreeStore(store);
    const row: WorktreeRecord = {
      id: 'wt-task-1',
      taskId: 'task-1',
      memberId: 'coder',
      repoPath,
      worktreePath,
      branch: 'pa/task-1',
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

    const notes: { taskId: string; kind: string; text: string }[] = [];
    const center = {
      view: () => ({ tasks: [] }),
      note: (_actor: unknown, input: { taskId: string; kind: string; text: string }) => {
        notes.push(input);
        return { ok: true };
      },
    };
    const events: { event: string; payload: Record<string, unknown> }[] = [];
    const handlers = new Map<string, (payload: unknown) => unknown>();
    const ctx: Record<string, unknown> = {
      'worktrees:store': worktrees,
      'task-board:center': center,
      fs: () => fs,
      on: (event: string, handler: (payload: unknown) => unknown) => {
        handlers.set(event, handler);
        return () => undefined;
      },
      emit: (event: string, payload: Record<string, unknown>) => {
        events.push({ event, payload });
      },
      effect: (run: () => unknown) => run(),
    };
    await applyWorktreesPlugin(ctx, {
      dataDir,
      exec,
      file: {
        open: () => Promise.resolve({ write: () => Promise.resolve(), dispose: () => undefined }),
      },
    });
    await whenStartupReconciled(ctx);

    await handlers.get('worktrees/command')?.({ op: 'remove', id: 'wt-task-1' });

    expect(existsSync(worktreePath)).toBe(false);
    expect(worktrees.getById('wt-task-1')).toBeNull();
    expect(realpathSync.native(join(repoPath, 'node_modules', '@feng', 'contracts'))).toBe(
      realpathSync.native(join(repoPath, 'packages', 'contracts')),
    );
    const states = events
      .filter((item) => item.event === WORKTREES_STATE_EVENT)
      .map((item) => item.payload['state'] as { op: string; notice?: string; errors: string[] });
    const notice = states.find((state) => state.op === 'dependencies')?.notice ?? '';
    expect(notice).toContain('已改回原项目同名路径');
    expect(notes).toHaveLength(1);
    expect(notes[0]?.kind).toBe('worktree_deps_repaired');
    expect(notes[0]?.text).toContain('@feng/contracts');
    expect(states.find((state) => state.op === 'remove')?.errors).toEqual([]);
  });
});

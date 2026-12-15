import { execFile, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { removeTempDirSync } from './helpers/remove-temp-dir';
import {
  AUDIT_ENTRY_EVENT,
  parseAuditEntryEvent,
  parsePluginCommand,
  parsePluginEvent,
  parseWorktreesPathEvent,
  parseWorktreesStateEvent,
  WORKTREES_COMMAND_EVENT,
  WORKTREES_PATH_EVENT,
  WORKTREES_STATE_EVENT,
  type WorktreeRecord,
} from '../../packages/contracts/src/index';
import { openStore, createWorktreeStore, type Store } from '../../packages/store/src/index';
import { createAuditWriter } from '../../apps/base/src/audit';

const {
  addWorktree,
  configureGitDeps,
  diffChanges,
  gitHead,
  listBranches,
  listWorktrees,
  linkWorktreeDependencies,
  mergeWorktree,
  previewMerge,
  removeWorktree,
  undoMerge,
} = await import('../../plugins/worktrees/git.mjs');
const {
  branchNameFor,
  checkWritePath,
  configurePathDeps,
  normalizePath,
  sanitizeBranchPart,
  taskDirectory,
} = await import('../../plugins/worktrees/paths.mjs');
const { configureStateDeps, reconcileRecords } = await import('../../plugins/worktrees/state.mjs');
const { IDLE_DIRECTORY, parkWorktree } = await import('../../plugins/worktrees/idle-pool.mjs');
const { default: applyWorktreesPlugin } = await import('../../plugins/worktrees/server/index.mjs');

const execFileAsync = promisify(execFile);
const controlledExec = {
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
        maxBuffer: 10 * 1024 * 1024,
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
        timedOut: failure.killed === true || failure.code === 'ETIMEDOUT',
      };
    }
  },
};
const controlledFs = {
  mkdir: (path: string) => {
    mkdirSync(path, { recursive: true });
    return Promise.resolve();
  },
  exists: (path: string) => Promise.resolve(existsSync(path)),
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
configureGitDeps({ exec: controlledExec, fs: controlledFs });
configurePathDeps({ exec: controlledExec, fs: controlledFs });
configureStateDeps({ exists: controlledFs.exists });

const root = fileURLToPath(new URL('../../', import.meta.url));
const migrationsDir = join(root, 'packages/store/migrations');
const temporaryDirs: string[] = [];
const openedStores: Store[] = [];

function makeRepo(): { root: string; repoPath: string } {
  const scratch = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}m10-repo-`),
  );
  temporaryDirs.push(scratch);
  const repoPath = join(scratch, 'repo');
  mkdirSync(repoPath);
  execFileSync('git', ['init', '-q', repoPath]);
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoPath });
  writeFileSync(join(repoPath, 'README.md'), '# 模板仓库\n');
  mkdirSync(join(repoPath, 'src'));
  writeFileSync(join(repoPath, 'src', 'app.ts'), 'export const ok = true;\n');
  execFileSync('git', ['add', '.'], { cwd: repoPath });
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'],
    { cwd: repoPath },
  );
  return { root: scratch, repoPath };
}

function makeStore(): { store: Store; worktrees: ReturnType<typeof createWorktreeStore> } {
  const scratch = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}m10-store-`),
  );
  temporaryDirs.push(scratch);
  const store = openStore(join(scratch, 'settings.db'), migrationsDir);
  openedStores.push(store);
  return { store, worktrees: createWorktreeStore(store) };
}

function record(overrides: Partial<WorktreeRecord> = {}): WorktreeRecord {
  return {
    id: 'wt-1',
    taskId: 'm10-task-one',
    memberId: 'coder',
    repoPath: '/repo',
    worktreePath: '/copy',
    branch: 'pa/m10-task-one',
    baseRef: 'HEAD',
    allowedPaths: ['src/**'],
    status: 'active',
    createdAt: 1,
    mergedCommit: null,
    preMergeHead: null,
    mergedAt: null,
    undoDeadline: null,
    ...overrides,
  };
}

function commitChange(worktreePath: string, file: string, text: string, message: string): void {
  const target = join(worktreePath, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
  execFileSync('git', ['add', '.'], { cwd: worktreePath });
  execFileSync('git', ['commit', '-q', '-m', message], { cwd: worktreePath });
}

async function makePluginHarness(
  worktrees: ReturnType<typeof createWorktreeStore>,
  dataDir: string,
  fsImpl: typeof controlledFs = controlledFs,
) {
  const listeners = new Map<string, ((payload: unknown) => void | Promise<void>)[]>();
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const ctx: Record<string, unknown> = {
    'worktrees:store': worktrees,
    fs: () => fsImpl,
  };
  ctx['on'] = (event: string, handler: (payload: unknown) => void | Promise<void>) => {
    const next = [...(listeners.get(event) ?? []), handler];
    listeners.set(event, next);
    return () =>
      listeners.set(
        event,
        next.filter((item) => item !== handler),
      );
  };
  ctx['emit'] = (event: string, payload: Record<string, unknown>) => {
    events.push({ event, payload });
    for (const handler of [...(listeners.get(event) ?? [])]) {
      void handler(payload);
    }
  };
  ctx['effect'] = (run: () => void) => {
    run();
  };
  const resources = {
    dataDir,
    exec: controlledExec,
    file: {
      open: (path: string) =>
        Promise.resolve({
          write: (text: string) => {
            writeFileSync(path, text);
            return Promise.resolve();
          },
          dispose: () => undefined,
        }),
    },
  };
  await applyWorktreesPlugin(ctx, resources);
  return {
    events,
    stateEvents: () =>
      events
        .filter((item) => item.event === WORKTREES_STATE_EVENT)
        .map(
          (item) =>
            item.payload['state'] as {
              op: string;
              errors: readonly string[];
              rows: readonly WorktreeRecord[];
              merge?: {
                clean: boolean;
                conflicts: readonly string[];
                files: readonly string[];
                message?: string;
              };
            },
        ),
    command: async (payload: Record<string, unknown>) => {
      for (const handler of [...(listeners.get(WORKTREES_COMMAND_EVENT) ?? [])]) {
        await handler(payload);
      }
    },
  };
}

afterEach(() => {
  for (const store of openedStores.splice(0)) {
    store.close();
  }
  for (const dir of temporaryDirs.splice(0)) {
    removeTempDirSync(dir);
  }
});

describe('M10 工作副本第一半', () => {
  it('两件任务各建一份副本，git worktree list 能看到，表也记两行', async () => {
    const { root: scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const baseRef = await gitHead(repoPath);
    const branches = await listBranches(repoPath);

    const firstBranch = branchNameFor('m10/task one', branches);
    const firstPath = join(scratch, 'data', '工作副本', taskDirectory('m10/task one'));
    await addWorktree({ repoPath, worktreePath: firstPath, branch: firstBranch, baseRef });
    worktrees.insert(
      record({
        id: 'wt-1',
        taskId: 'm10/task one',
        worktreePath: firstPath,
        branch: firstBranch,
        repoPath,
        baseRef,
      }),
    );

    const secondBranch = branchNameFor('m10/task one', [...branches, firstBranch]);
    const secondPath = join(scratch, 'data', '工作副本', taskDirectory('m10/task two'));
    await addWorktree({ repoPath, worktreePath: secondPath, branch: secondBranch, baseRef });
    worktrees.insert(
      record({
        id: 'wt-2',
        taskId: 'm10/task two',
        worktreePath: secondPath,
        branch: secondBranch,
        repoPath,
        baseRef,
      }),
    );

    expect(firstBranch).toBe('pa/m10-task-one');
    expect(secondBranch).toBe('pa/m10-task-one-2');
    expect(worktrees.list()).toHaveLength(2);
    const gitRows = await listWorktrees(repoPath);
    const copies = gitRows.filter((item) => item.branch.startsWith('pa/'));
    expect(copies).toHaveLength(2);
    expect(copies.some((item) => normalizePath(item.path) === normalizePath(firstPath))).toBe(true);
    expect(copies.some((item) => normalizePath(item.path) === normalizePath(secondPath))).toBe(
      true,
    );
    const reconciled = reconcileRecords(worktrees.list(), gitRows);
    expect(reconciled.every((item) => item.status === 'active')).toBe(true);
  });

  it('分支名按规则整理，超长截断，重名加序号', () => {
    expect(sanitizeBranchPart('M10/Task One!!')).toBe('m10-task-one');
    expect(sanitizeBranchPart('X'.repeat(100))).toHaveLength(40);
    expect(branchNameFor('M10/Task One!!')).toBe('pa/m10-task-one');
    expect(branchNameFor('M10/Task One!!', ['pa/m10-task-one'])).toBe('pa/m10-task-one-2');
    expect(branchNameFor('M10/Task One!!', ['pa/m10-task-one', 'pa/m10-task-one-2'])).toBe(
      'pa/m10-task-one-3',
    );
  });

  it('白名单内放行、白名单外拦下并留审计、副本外返回越界', () => {
    const { store } = makeStore();
    const audit = createAuditWriter(store);
    const worktreePath = join(
      tmpdir(),
      `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}m10-check`,
      'copy',
    );
    const allowedPaths = ['src/**', 'README.md'];

    const allowed = checkWritePath({
      worktreePath,
      candidatePath: `${worktreePath}/src/../src/app.ts`,
      allowedPaths,
      caseInsensitive: true,
    });
    expect(allowed.result).toBe('allowed');

    const caseInsensitive = checkWritePath({
      worktreePath,
      candidatePath: `${worktreePath}/SRC/APP.TS`,
      allowedPaths,
      caseInsensitive: true,
    });
    expect(caseInsensitive.result).toBe('allowed');
    expect(
      checkWritePath({
        worktreePath,
        candidatePath: `${worktreePath}/SRC/APP.TS`,
        allowedPaths,
        caseInsensitive: false,
      }).result,
    ).toBe('blocked');

    const blocked = checkWritePath({
      worktreePath,
      candidatePath: `${worktreePath}/secret.txt`,
      allowedPaths,
      caseInsensitive: true,
    });
    expect(blocked.result).toBe('blocked');
    expect(blocked.reason).toContain('白名单');

    const outside = checkWritePath({
      worktreePath,
      candidatePath: `${worktreePath}/../outside.txt`,
      allowedPaths,
      caseInsensitive: true,
    });
    expect(outside.result).toBe('outside');

    audit.append({
      type: AUDIT_ENTRY_EVENT,
      pluginId: 'worktrees',
      taskId: 'm10-task-one',
      approvalId: 'worktree-blocked-m10-task-one',
      kind: 'worktree_blocked',
      actor: 'worktrees',
      payload: { path: blocked.normalizedPath, reason: blocked.reason },
      at: 1,
    });
    const rows = audit.listByTask('m10-task-one');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe('worktree_blocked');
  });

  it('手工删目录后列表标 missing，删除照样清干净', async () => {
    const { root: scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const baseRef = await gitHead(repoPath);
    const worktreePath = join(scratch, 'data', '工作副本', 'm10-missing');
    const branch = branchNameFor('m10-missing');
    await addWorktree({ repoPath, worktreePath, branch, baseRef });
    const row = record({
      id: 'wt-missing',
      taskId: 'm10-missing',
      repoPath,
      worktreePath,
      branch,
      baseRef,
    });
    worktrees.insert(row);

    rmSync(worktreePath, { recursive: true, force: true });
    const reconciled = reconcileRecords([row], await listWorktrees(repoPath));
    expect(reconciled[0]?.status).toBe('missing');
    worktrees.setStatus(row.id, 'missing');
    expect(worktrees.getById(row.id)?.status).toBe('missing');

    const removal = await removeWorktree({ repoPath, worktreePath, branch });
    expect(removal.errors).toHaveLength(0);
    expect(existsSync(worktreePath)).toBe(false);
    expect((await listBranches(repoPath)).includes(branch)).toBe(false);
    expect((await listWorktrees(repoPath)).some((item) => item.branch === branch)).toBe(false);
    expect(worktrees.remove(row.id)).toBe(true);
    expect(worktrees.list()).toHaveLength(0);
  });

  it('迁移建出 worktrees 表且预留合并/撤销字段，契约守卫认新命令和事件', () => {
    const { store } = makeStore();
    const columns = store.db
      .prepare("SELECT name FROM pragma_table_info('worktrees')")
      .all()
      .map((item) => (item as { name: string }).name);
    expect(columns).toEqual([
      'id',
      'task_id',
      'member_id',
      'repo_path',
      'worktree_path',
      'branch',
      'base_ref',
      'allowed_paths',
      'status',
      'created_at',
      'merged_commit',
      'pre_merge_head',
      'merged_at',
      'undo_deadline',
      'note',
    ]);

    const stateEvent = {
      type: WORKTREES_STATE_EVENT,
      pluginId: 'worktrees',
      state: { rows: [record()], op: 'ready', errors: [] },
    };
    expect(parseWorktreesStateEvent(stateEvent)).not.toBeNull();
    expect(parsePluginEvent(stateEvent)?.type).toBe(WORKTREES_STATE_EVENT);

    const pathEvent = {
      type: WORKTREES_PATH_EVENT,
      pluginId: 'worktrees',
      taskId: 'm10-task-one',
      path: '/copy/secret.txt',
      result: 'blocked',
      normalizedPath: '/copy/secret.txt',
      relativePath: 'secret.txt',
      reason: '白名单外',
      at: 1,
    };
    expect(parseWorktreesPathEvent(pathEvent)).not.toBeNull();
    expect(parsePluginEvent(pathEvent)?.type).toBe(WORKTREES_PATH_EVENT);

    expect(
      parsePluginCommand({
        type: 'plugin:event',
        pluginId: 'worktrees',
        requestId: 'request-1',
        event: WORKTREES_COMMAND_EVENT,
        payload: { op: 'create', taskId: 'm10-task-one' },
      }),
    ).not.toBeNull();

    const auditEntry = {
      type: AUDIT_ENTRY_EVENT,
      pluginId: 'worktrees',
      taskId: 'm10-task-one',
      approvalId: 'worktree-blocked-m10-task-one',
      kind: 'worktree_blocked',
      actor: 'worktrees',
      payload: {},
      at: 1,
    };
    expect(parseAuditEntryEvent(auditEntry)?.kind).toBe('worktree_blocked');
  });
});

describe('工作副本依赖链接', () => {
  it('根目录和各包的 node_modules 用目录链接复用，删副本不删主仓库依赖', async () => {
    const { root: scratch, repoPath } = makeRepo();
    const rootModules = join(repoPath, 'node_modules');
    const packageModules = join(repoPath, 'packages', 'demo', 'node_modules');
    mkdirSync(rootModules, { recursive: true });
    mkdirSync(packageModules, { recursive: true });
    writeFileSync(join(rootModules, 'root-dependency.txt'), '根依赖');
    writeFileSync(join(packageModules, 'package-dependency.txt'), '包依赖');
    writeFileSync(join(repoPath, '.gitignore'), 'node_modules/\n');
    writeFileSync(join(repoPath, 'package.json'), '{"name":"demo"}\n');
    mkdirSync(join(repoPath, 'packages', 'demo'), { recursive: true });
    writeFileSync(join(repoPath, 'packages', 'demo', 'package.json'), '{"name":"@demo/pkg"}\n');
    execFileSync('git', ['add', '.'], { cwd: repoPath });
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'deps'],
      { cwd: repoPath },
    );
    const dataDir = join(scratch, 'data');
    const worktreePath = join(dataDir, '工作副本', taskDirectory('deps-task'));
    const branch = branchNameFor('deps-task');
    await addWorktree({ repoPath, worktreePath, branch, baseRef: await gitHead(repoPath) });

    const linked = await linkWorktreeDependencies({ repoPath, worktreePath, fs: controlledFs });
    expect([...linked].sort()).toEqual(['.', 'packages/demo']);
    expect(readFileSync(join(worktreePath, 'node_modules', 'root-dependency.txt'), 'utf8')).toBe(
      '根依赖',
    );
    expect(
      readFileSync(
        join(worktreePath, 'packages', 'demo', 'node_modules', 'package-dependency.txt'),
        'utf8',
      ),
    ).toBe('包依赖');

    await removeWorktree({ repoPath, worktreePath, branch });
    expect(readFileSync(join(rootModules, 'root-dependency.txt'), 'utf8')).toBe('根依赖');
    expect(readFileSync(join(packageModules, 'package-dependency.txt'), 'utf8')).toBe('包依赖');
  });
});

describe('M10 工作副本后一半：合并、撤销与披露', () => {
  async function singleWorktree(taskId = 'm10-merge-task') {
    const { root: scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const baseRef = await gitHead(repoPath);
    const branch = branchNameFor(taskId);
    const worktreePath = join(scratch, 'data', '工作副本', taskDirectory(taskId));
    await addWorktree({ repoPath, worktreePath, branch, baseRef });
    commitChange(worktreePath, 'src/app.ts', `export const ok = '${taskId}';\n`, taskId);
    worktrees.insert(
      record({
        id: `wt-${taskId}`,
        taskId,
        repoPath,
        worktreePath,
        branch,
        baseRef,
      }),
    );
    return { scratch, repoPath, worktrees, branch, worktreePath, taskId };
  }

  it('两份副本改同一行：第一份合并成功，第二份预演报冲突并置 needs_decision', async () => {
    const { scratch, repoPath, worktrees } = await singleWorktree('m10-conflict-one');
    const baseRef = await gitHead(repoPath);
    const secondBranch = branchNameFor('m10-conflict-two', [...(await listBranches(repoPath))]);
    const secondPath = join(scratch, 'data', '工作副本', taskDirectory('m10-conflict-two'));
    await addWorktree({ repoPath, worktreePath: secondPath, branch: secondBranch, baseRef });
    commitChange(secondPath, 'src/app.ts', "export const ok = 'two';\n", 'conflict-two');
    worktrees.insert(
      record({
        id: 'wt-conflict-two',
        taskId: 'm10-conflict-two',
        repoPath,
        worktreePath: secondPath,
        branch: secondBranch,
        baseRef,
      }),
    );

    const harness = await makePluginHarness(worktrees, join(scratch, 'data'));
    const headBefore = await gitHead(repoPath);
    await harness.command({ op: 'merge', id: 'wt-m10-conflict-one', targetBranch: 'main' });
    const headAfterFirst = await gitHead(repoPath);
    expect(headAfterFirst).not.toBe(headBefore);
    expect(worktrees.getById('wt-m10-conflict-one')?.status).toBe('merged');

    await harness.command({ op: 'merge', id: 'wt-conflict-two', targetBranch: 'main' });
    const last = harness.stateEvents().at(-1);
    expect(worktrees.getById('wt-conflict-two')?.status).toBe('needs_decision');
    expect(last?.op).toBe('merge');
    expect(last?.merge?.clean).toBe(false);
    expect(last?.merge?.conflicts).toContain('src/app.ts');
    expect(last?.errors.some((line) => line.includes('冲突文件'))).toBe(true);
    expect(await gitHead(repoPath)).toBe(headAfterFirst);

    const preview = await previewMerge(repoPath, 'main', secondBranch);
    expect(preview.clean).toBe(false);
    expect(preview.conflicts).toContain('src/app.ts');
    // 真跑两轮 git 合并：单独跑约 1 秒，全量并发时实测 5.06 秒，默认 5 秒不够。
  });

  it('主仓库里改着分支也改的文件时拒绝合并并列出该文件', async () => {
    const { scratch, repoPath, worktrees } = await singleWorktree('m10-dirty');
    writeFileSync(join(repoPath, 'src', 'app.ts'), "export const ok = 'main-dirty';\n");
    const harness = await makePluginHarness(worktrees, join(scratch, 'data'));
    const headBefore = await gitHead(repoPath);

    await harness.command({ op: 'merge', id: 'wt-m10-dirty', targetBranch: 'main' });
    const last = harness.stateEvents().at(-1);
    expect(last?.errors.some((line) => line.includes('还有没存进版本记录的改动'))).toBe(true);
    expect(last?.errors.some((line) => line.includes('src/app.ts'))).toBe(true);
    expect(await gitHead(repoPath)).toBe(headBefore);
    expect(worktrees.getById('wt-m10-dirty')?.status).toBe('active');
    // 这条真跑 git：建临时仓库、worktree add、一次预演加一次合并，约 18 个真子进程；
    // 干净状态单跑实测 4 秒上下，机器忙时超过 5 秒默认上限，放宽到 30 秒留足忙时余量。
  }, 30_000);

  it('主仓库只有无关的未提交文件时照常合并', async () => {
    const { scratch, repoPath, worktrees } = await singleWorktree('m10-unrelated-dirty');
    writeFileSync(join(repoPath, 'dirty.txt'), '未提交\n');
    const harness = await makePluginHarness(worktrees, join(scratch, 'data'));
    const headBefore = await gitHead(repoPath);

    await harness.command({ op: 'merge', id: 'wt-m10-unrelated-dirty', targetBranch: 'main' });
    const last = harness.stateEvents().at(-1);
    expect(last?.errors).toEqual([]);
    expect(worktrees.getById('wt-m10-unrelated-dirty')?.status).toBe('merged');
    expect(await gitHead(repoPath)).not.toBe(headBefore);
    expect(readFileSync(join(repoPath, 'dirty.txt'), 'utf8')).toBe('未提交\n');
    // 真跑 git 合并：建临时仓库、worktree add、预演加一次快进合并，放宽到 30 秒。
  }, 30_000);

  it('24 小时窗口内撤销成功，HEAD 回到 pre_merge_head', async () => {
    const { scratch, repoPath, worktrees } = await singleWorktree('m10-undo-ok');
    const harness = await makePluginHarness(worktrees, join(scratch, 'data'));
    await harness.command({ op: 'merge', id: 'wt-m10-undo-ok', targetBranch: 'main' });
    const merged = worktrees.getById('wt-m10-undo-ok');
    expect(merged?.status).toBe('merged');
    expect(merged?.preMergeHead).toBeTruthy();
    expect(merged?.undoDeadline).toBe((merged?.mergedAt ?? 0) + 24 * 60 * 60 * 1000);

    await harness.command({ op: 'undo', id: 'wt-m10-undo-ok', targetBranch: 'main' });
    expect(await gitHead(repoPath)).toBe(merged?.preMergeHead);
    expect(worktrees.getById('wt-m10-undo-ok')?.status).toBe('active');
    expect(worktrees.getById('wt-m10-undo-ok')?.mergedCommit).toBeNull();
    // 这条真跑 git：建临时仓库、worktree add、一次合并加一次 reset，约 18 个真子进程；
    // 干净状态单跑实测 4.1 秒，机器忙时超过 5 秒默认上限，放宽到 30 秒留足忙时余量。
  }, 30_000);

  it('目标分支有新提交后撤销被拒', async () => {
    const { repoPath, worktrees } = await singleWorktree('m10-undo-blocked');
    const merged = await mergeWorktree({
      repoPath,
      targetBranch: 'main',
      branch: 'pa/m10-undo-blocked',
      taskId: 'm10-undo-blocked',
    });
    const mergedAt = Date.now();
    worktrees.updateMerge('wt-m10-undo-blocked', {
      status: 'merged',
      preMergeHead: merged.preMergeHead,
      mergedCommit: merged.mergedCommit,
      mergedAt,
      undoDeadline: mergedAt + 24 * 60 * 60 * 1000,
    });
    writeFileSync(join(repoPath, 'after.txt'), 'after\n');
    execFileSync('git', ['add', '.'], { cwd: repoPath });
    execFileSync('git', ['commit', '-q', '-m', 'after merge'], { cwd: repoPath });

    await expect(
      undoMerge({
        repoPath,
        targetBranch: 'main',
        preMergeHead: merged.preMergeHead,
        mergedCommit: merged.mergedCommit,
        mergedAt,
      }),
    ).rejects.toThrow('已有新的版本记录');
    expect(await gitHead(repoPath)).not.toBe(merged.preMergeHead);
  });

  it('撤回条文案同时含影响文件数和撤回截止时间', async () => {
    const { scratch, repoPath, worktrees } = await singleWorktree('m10-notice');
    const harness = await makePluginHarness(worktrees, join(scratch, 'data'));
    await harness.command({ op: 'merge', id: 'wt-m10-notice', targetBranch: 'main' });
    const message = harness.stateEvents().at(-1)?.merge?.message ?? '';
    expect(message).toMatch(
      /^已将 1 个文件的改动并回原项目。撤回截止 \d{4}-\d{2}-\d{2} \d{2}:\d{2}，如果在此之前原项目有新的版本记录，就无法撤回。$/,
    );
    const mergedRow = worktrees.getById('wt-m10-notice');
    expect(await gitHead(repoPath)).not.toBe(mergedRow?.preMergeHead);

    const diff = await diffChanges(repoPath, 'HEAD~1', 'HEAD');
    expect(diff.files).toContain('src/app.ts');
    expect(diff.stat).toContain('src/app.ts');
  });
});

describe('M10 删副本不留半截', () => {
  it('删目录失败时保留登记记录，并把失败报给调用方', async () => {
    const { root: scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const baseRef = await gitHead(repoPath);
    const branch = 'pa/m10-keep-record';
    const worktreePath = join(scratch, 'data', '工作副本', 'm10-keep-record');
    // 故意不建真 worktree，只留一个删不掉的目录：git worktree remove 会报“不是工作树”，
    // 目录删除又被文件占用挡住，最终必须判定为没清干净。
    mkdirSync(worktreePath, { recursive: true });
    writeFileSync(join(worktreePath, 'src.ts'), 'export const x = 1;\n');
    execFileSync('git', ['branch', branch, baseRef], { cwd: repoPath });
    worktrees.insert(
      record({
        id: 'wt-keep',
        taskId: 'm10-keep-record',
        repoPath,
        worktreePath,
        branch,
      }),
    );

    const busyFs = {
      ...controlledFs,
      remove: () => Promise.reject(new Error('EBUSY: resource busy or locked')),
    };
    configureGitDeps({ exec: controlledExec, fs: busyFs });
    configurePathDeps({ exec: controlledExec, fs: busyFs });
    configureStateDeps({ exists: busyFs.exists });
    try {
      const harness = await makePluginHarness(worktrees, join(scratch, 'data'), busyFs);
      await harness.command({ op: 'remove', id: 'wt-keep' });

      expect(worktrees.list().map((row) => row.id)).toContain('wt-keep');
      const errors = harness.stateEvents().at(-1)?.errors ?? [];
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.join('\n')).toMatch(/EBUSY|删除目录|删不掉/);
    } finally {
      configureGitDeps({ exec: controlledExec, fs: controlledFs });
      configurePathDeps({ exec: controlledExec, fs: controlledFs });
      configureStateDeps({ exists: controlledFs.exists });
    }
  });

  it('git 标了 locked 的工作树先解锁再删，删得掉', async () => {
    const { root: scratch, repoPath } = makeRepo();
    const baseRef = await gitHead(repoPath);
    const branch = 'pa/m10-locked';
    const worktreePath = join(scratch, 'data', '工作副本', 'm10-locked');
    await addWorktree({ repoPath, worktreePath, branch, baseRef });
    execFileSync('git', ['worktree', 'lock', worktreePath], { cwd: repoPath });
    // 锁着的副本 git worktree remove 会直接拒，必须先 git worktree unlock 再删。
    const lockedRow = (await listWorktrees(repoPath)).find(
      (item: { path: string }) => normalizePath(item.path) === normalizePath(worktreePath),
    );
    expect((lockedRow as { locked?: boolean } | undefined)?.locked).toBe(true);

    const result = await removeWorktree({ repoPath, worktreePath, branch });

    expect(result.errors).toEqual([]);
    expect(existsSync(worktreePath)).toBe(false);
    expect(
      (await listWorktrees(repoPath)).some(
        (item: { path: string }) => normalizePath(item.path) === normalizePath(worktreePath),
      ),
    ).toBe(false);
    expect(await listBranches(repoPath)).not.toContain(branch);
  });

  it('目录在 git 里没登记时跳过 worktree remove，直接删目录', async () => {
    const { root: scratch, repoPath } = makeRepo();
    const baseRef = await gitHead(repoPath);
    const branch = 'pa/m10-unregistered';
    const worktreePath = join(scratch, 'data', '工作副本', 'm10-unregistered');
    execFileSync('git', ['branch', branch, baseRef], { cwd: repoPath });
    // 造一个 git 完全不知道的副本目录（像登记已被 prune 掉、目录是手工拷来的）：
    // git worktree remove 必报 “is not a working tree”，只能跳过它直接删目录。
    mkdirSync(join(worktreePath, 'src'), { recursive: true });
    writeFileSync(join(worktreePath, 'src', 'app.ts'), 'export const ok = false;\n');
    expect(
      (await listWorktrees(repoPath)).some(
        (item: { path: string }) => normalizePath(item.path) === normalizePath(worktreePath),
      ),
    ).toBe(false);

    const result = await removeWorktree({ repoPath, worktreePath, branch });

    expect(result.errors).toEqual([]);
    expect(existsSync(worktreePath)).toBe(false);
    expect(await listBranches(repoPath)).not.toContain(branch);
  });

  it('工作树目录已被手工删掉时，先清登记再删分支，删干净后登记也删', async () => {
    const { root: scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const baseRef = await gitHead(repoPath);
    const branch = 'pa/m10-gone-dir';
    const worktreePath = join(scratch, 'data', '工作副本', 'm10-gone-dir');
    await addWorktree({ repoPath, worktreePath, branch, baseRef });
    worktrees.insert(
      record({ id: 'wt-gone', taskId: 'm10-gone-dir', repoPath, worktreePath, branch }),
    );
    rmSync(worktreePath, { recursive: true, force: true });

    const harness = await makePluginHarness(worktrees, join(scratch, 'data'));
    await harness.command({ op: 'remove', id: 'wt-gone' });

    expect(harness.stateEvents().at(-1)?.errors ?? []).toEqual([]);
    expect(worktrees.getById('wt-gone')).toBeNull();
    expect(await listBranches(repoPath)).not.toContain(branch);
  });

  it('git 抢锁报错时重试，分支照样删掉', async () => {
    const { root: scratch, repoPath } = makeRepo();
    const baseRef = await gitHead(repoPath);
    const branch = 'pa/m10-lock-retry';
    const worktreePath = join(scratch, 'data', '工作副本', 'm10-lock-retry');
    await addWorktree({ repoPath, worktreePath, branch, baseRef });

    let locked = 0;
    const lockOnceExec = {
      run: async (
        command: string,
        args: readonly string[],
        options: { cwd?: string; timeoutMs?: number } = {},
      ) => {
        if (locked === 0 && args.includes('branch') && args.includes('-D')) {
          locked += 1;
          return {
            code: 1,
            stdout: '',
            stderr:
              "error: could not delete reference refs/heads/pa/m10-lock-retry: Unable to create '.git/packed-refs.lock': File exists.",
            timedOut: false,
          };
        }
        return controlledExec.run(command, args, options);
      },
    };
    configureGitDeps({ exec: lockOnceExec, fs: controlledFs });
    configurePathDeps({ exec: lockOnceExec, fs: controlledFs });
    configureStateDeps({ exists: controlledFs.exists });
    try {
      const result = await removeWorktree({ repoPath, worktreePath, branch });
      expect(locked).toBe(1);
      expect(result.errors).toEqual([]);
      expect(await listBranches(repoPath)).not.toContain(branch);
      expect(existsSync(worktreePath)).toBe(false);
    } finally {
      configureGitDeps({ exec: controlledExec, fs: controlledFs });
      configurePathDeps({ exec: controlledExec, fs: controlledFs });
      configureStateDeps({ exists: controlledFs.exists });
    }
  });

  it('数据目录带 8.3 短名时，删除目录走作用域内路径，登记和分支都清干净', async () => {
    // 真实环境里基座把插件数据目录授权成 8.3 短路径（如 C:\Users\SOMEON~1\...），
    // git 却把同一个目录解成长路径（C:\Users\someone-long-name\...）。两者字面不同，
    // relative 对不上 scope 根就判越界，直接按 git 路径删目录永远落空。
    // 用 junction 造同一个物理目录的两个字面：别名路径当“作用域根 + 数据目录”，
    // git 经 junction 解出的是物理路径（长路径字面），和别名字面不挨着。
    const { root: scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const physicalDataDir = join(scratch, 'data-physical');
    const dataDir = join(scratch, 'data-alias');
    mkdirSync(physicalDataDir, { recursive: true });
    symlinkSync(physicalDataDir, dataDir, 'junction');

    const scopeRoot = dataDir;
    const inScope = (path: string) => {
      const rel = relative(resolve(scopeRoot), resolve(path));
      return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..');
    };
    const canRead = (path: string) => {
      const rel = relative(realpathSync.native(repoPath), resolve(path));
      return inScope(path) || rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..');
    };
    // 模拟 scoped fs：只在插件私有目录内放行，越界报“文件访问越界”。
    const scopedFs = {
      mkdir: (path: string) => {
        if (!inScope(path)) {
          return Promise.reject(new Error(`插件 worktrees 的文件访问越界：${path}`));
        }
        mkdirSync(path, { recursive: true });
        return Promise.resolve();
      },
      exists: (path: string) => {
        if (!canRead(path)) {
          return Promise.reject(new Error(`插件 worktrees 的文件访问越界：${path}`));
        }
        return Promise.resolve(existsSync(path));
      },
      remove: (path: string) => {
        if (!inScope(path)) {
          return Promise.reject(new Error(`插件 worktrees 的文件访问越界：${path}`));
        }
        rmSync(path, { recursive: true, force: true });
        return Promise.resolve();
      },
      realpath: (path: string) => {
        if (!inScope(path)) {
          return Promise.reject(new Error(`插件 worktrees 的文件访问越界：${path}`));
        }
        return Promise.resolve(path);
      },
      linkDirectory: (path: string, target: string) => {
        if (!inScope(path)) {
          return Promise.reject(new Error(`插件 worktrees 的文件访问越界：${path}`));
        }
        mkdirSync(dirname(path), { recursive: true });
        symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
        return Promise.resolve();
      },
    };
    configureGitDeps({ exec: controlledExec, fs: scopedFs });
    configurePathDeps({ exec: controlledExec, fs: scopedFs });
    configureStateDeps({ exists: scopedFs.exists });
    try {
      const harness = await makePluginHarness(worktrees, dataDir, scopedFs);
      await harness.command({
        op: 'create',
        taskId: 'm10-scope-junction',
        memberId: 'e2e',
        repoPath,
        allowedPaths: ['src/**'],
      });
      const row = worktrees.getByTask('m10-scope-junction');
      expect(harness.stateEvents().at(-1)?.errors ?? []).toEqual([]);
      expect(row).not.toBeNull();
      expect(existsSync(row!.worktreePath)).toBe(true);
      // 登记路径应已是 git 解出的物理路径：和 scope 根（别名）字面不同，直接按它删目录会被判越界。
      const rel = relative(resolve(dataDir), resolve(row!.worktreePath));
      expect(rel === '..' || rel.startsWith(`..${sep}`)).toBe(true);

      await harness.command({ op: 'remove', id: row!.id });
      expect(harness.stateEvents().at(-1)?.errors ?? []).toEqual([]);
      expect(worktrees.list()).toHaveLength(0);
      expect(
        existsSync(join(physicalDataDir, '工作副本', taskDirectory('m10-scope-junction'))),
      ).toBe(false);
      expect(await listBranches(repoPath)).not.toContain(row!.branch);
    } finally {
      configureGitDeps({ exec: controlledExec, fs: controlledFs });
      configurePathDeps({ exec: controlledExec, fs: controlledFs });
      configureStateDeps({ exists: controlledFs.exists });
    }
  });
});

describe('空闲工作副本走插件真接线', () => {
  it('上一件的副本收进空闲后，下一件同仓库的活经插件「新建」挪过去用，不再新检出', async () => {
    const { root: scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const dataDir = join(scratch, 'data');
    mkdirSync(dataDir, { recursive: true });
    // 插件判空闲池能不能用要列目录、读 .git 文件：给真文件系统的这两样。
    const fsWithList = {
      ...controlledFs,
      list: (path: string) => Promise.resolve(readdirSync(path)),
      readText: (path: string) => Promise.resolve(readFileSync(path, 'utf8')),
    };
    const harness = await makePluginHarness(worktrees, dataDir, fsWithList);
    await harness.command({ op: 'create', taskId: 'idle-first', memberId: 'coder', repoPath });
    const first = worktrees.getByTask('idle-first');
    expect(first).not.toBeNull();
    writeFileSync(join(first!.worktreePath, '没交的.txt'), '半成品\n');

    // 做完、过了撤回期：收进空闲（插件里 parkExpiredWorktree 同一个函数），登记和分支清掉。
    const idleRoot = join(dataDir, IDLE_DIRECTORY);
    mkdirSync(idleRoot, { recursive: true });
    const git = (args: string[], options: { cwd?: string } = {}) =>
      Promise.resolve(execFileSync('git', args, { cwd: options.cwd, encoding: 'utf8' }));
    const parked = await parkWorktree({ row: first!, idleRoot, runGit: git });
    worktrees.remove(first!.id);
    execFileSync('git', ['branch', '-D', first!.branch], { cwd: repoPath });

    await harness.command({ op: 'create', taskId: 'idle-second', memberId: 'coder', repoPath });
    expect(harness.stateEvents().at(-1)?.errors ?? []).toEqual([]);
    const second = worktrees.getByTask('idle-second');
    expect(second).not.toBeNull();
    // 空闲那份被挪走了（插件读 .git 文件认出它属于这个仓库），新任务在自己的分支上、干净。
    expect(existsSync(parked)).toBe(false);
    expect(readdirSync(idleRoot)).toEqual([]);
    expect(existsSync(join(second!.worktreePath, '没交的.txt'))).toBe(false);
    expect(
      execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: second!.worktreePath,
        encoding: 'utf8',
      }).trim(),
    ).toBe(second!.branch);
    const copies = (await listWorktrees(repoPath)).filter((item) => item.branch.startsWith('pa/'));
    expect(copies).toHaveLength(1);
  }, 60_000);
});

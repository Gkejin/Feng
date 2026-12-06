import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { removeTempDirSync } from './helpers/remove-temp-dir';
import {
  APPROVAL_COMMAND_EVENT,
  APPROVAL_DECISION_EVENT,
  APPROVAL_STATE_EVENT,
  parseWorktreesStateEvent,
  WORKTREES_STATE_EVENT,
  type WorktreeCheckpointItem,
  type WorktreeUndoItem,
  type WorktreeUndoPreview,
} from '../../packages/contracts/src/index';
import { createWorktreeStore, openStore, type Store } from '../../packages/store/src/index';

const { configureGitDeps } = await import('../../plugins/worktrees/git.mjs');
const { configurePathDeps } = await import('../../plugins/worktrees/paths.mjs');
const { configureStateDeps } = await import('../../plugins/worktrees/state.mjs');
const { default: applyWorktreesPlugin } = await import('../../plugins/worktrees/server/index.mjs');
const undo = await import('../../plugins/worktrees/undo.mjs');

const root = fileURLToPath(new URL('../../', import.meta.url));
const migrationsDir = join(root, 'packages/store/migrations');
const temporaryDirs: string[] = [];
const openedStores: Store[] = [];
const disposers: (() => void | Promise<void>)[] = [];

const controlledExec = {
  run: async (
    command: string,
    args: readonly string[],
    options: { cwd?: string; timeoutMs?: number } = {},
  ) => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    try {
      const result = await promisify(execFile)(command, [...args], {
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
  readText: (path: string) => Promise.resolve(readFileSync(path, 'utf8')),
  writeText: (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, 'utf8');
    return Promise.resolve();
  },
  writeTextAtomic: (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, 'utf8');
    return Promise.resolve();
  },
  linkDirectory: () => Promise.resolve(),
  realpath: (path: string) => Promise.resolve(path),
};

configureGitDeps({ exec: controlledExec, fs: controlledFs });
configurePathDeps({ exec: controlledExec, fs: controlledFs });
configureStateDeps({ exists: controlledFs.exists });

function makeRepo(): { scratch: string; repoPath: string } {
  const scratch = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}wtu-repo-`),
  );
  temporaryDirs.push(scratch);
  const repoPath = join(scratch, 'repo');
  mkdirSync(repoPath);
  execFileSync('git', ['init', '-q', repoPath]);
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoPath });
  mkdirSync(join(repoPath, 'src'));
  writeFileSync(join(repoPath, 'src', 'app.ts'), 'export const ok = true;\n');
  execFileSync('git', ['add', '.'], { cwd: repoPath });
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'],
    { cwd: repoPath },
  );
  return { scratch, repoPath };
}

function makeStore() {
  const scratch = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}wtu-db-`),
  );
  temporaryDirs.push(scratch);
  const store = openStore(join(scratch, 'settings.db'), migrationsDir);
  openedStores.push(store);
  return { store, worktrees: createWorktreeStore(store) };
}

/** 恢复点记录里的元数据：messageId 这类信息钉在 beforeText 的 JSON 里。 */
function checkpointMeta(entry: { beforeText: string | null }): Record<string, unknown> {
  return JSON.parse(entry.beforeText ?? '') as Record<string, unknown>;
}

interface StateProbe {
  readonly op: string;
  readonly errors: readonly string[];
  readonly notice?: string;
  readonly undoHistory?: readonly WorktreeUndoItem[];
  readonly checkpoints?: readonly WorktreeCheckpointItem[];
  readonly undoPreview?: WorktreeUndoPreview;
  readonly checkpointBefore?: {
    readonly id?: string;
    readonly label?: string;
    readonly createdAt?: number;
    readonly reason?: string;
  };
  readonly checkpointForMessage?: {
    readonly id?: string;
    readonly label?: string;
    readonly createdAt?: number;
    readonly reason?: string;
  };
}

interface Harness {
  command(payload: Record<string, unknown>): Promise<void>;
  states(op?: string): readonly StateProbe[];
  approvalCards(): readonly { approvalId: string; card: Record<string, unknown> }[];
  approvalState(queue: readonly Record<string, unknown>[]): void;
  decide(approvalId: string, allowed: boolean): void;
  decideAndWait(approvalId: string, allowed: boolean): Promise<void>;
  dispose(): Promise<void>;
  listeners(): number;
}

async function makeHarness(dataDir: string, worktrees: ReturnType<typeof createWorktreeStore>) {
  const listeners = new Map<string, ((payload: unknown) => void | Promise<void>)[]>();
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const localDisposers: (() => void | Promise<void>)[] = [];
  const ctx: Record<string, unknown> = {
    'worktrees:store': worktrees,
    fs: () => controlledFs,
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
  const emit = (event: string, payload: Record<string, unknown>) => {
    events.push({ event, payload });
    for (const handler of [...(listeners.get(event) ?? [])]) {
      void handler(payload);
    }
  };
  ctx['emit'] = emit;
  ctx['effect'] = (run: () => void | Promise<void>) => {
    const result = run();
    if (typeof result === 'function') localDisposers.push(result);
    return result;
  };
  const resources = {
    dataDir,
    exec: controlledExec,
    timer: null,
    file: {
      open: (path: string) =>
        Promise.resolve({
          write: (text: string) => {
            writeFileSync(path, text, 'utf8');
            return Promise.resolve();
          },
          dispose: () => undefined,
        }),
    },
  };
  await applyWorktreesPlugin(ctx, resources);
  const harness: Harness = {
    command: async (payload) => {
      for (const handler of [...(listeners.get('worktrees/command') ?? [])]) {
        await handler(payload);
      }
    },
    states: (op) =>
      events
        .filter((item) => item.event === WORKTREES_STATE_EVENT)
        .map((item) => item.payload['state'] as StateProbe)
        .filter((state) => op === undefined || state.op === op),
    approvalCards: () =>
      events
        .filter((item) => item.event === APPROVAL_COMMAND_EVENT)
        .map(
          (item) =>
            item.payload as { op?: string; approvalId?: string; card?: Record<string, unknown> },
        )
        .filter((item) => item.op === 'enqueue')
        .map((item) => ({ approvalId: item.approvalId ?? '', card: item.card ?? {} })),
    approvalState: (queue) =>
      emit(APPROVAL_STATE_EVENT, {
        type: APPROVAL_STATE_EVENT,
        pluginId: 'approvals',
        state: { queue },
      }),
    decide: (approvalId, allowed) =>
      emit(APPROVAL_DECISION_EVENT, {
        type: APPROVAL_DECISION_EVENT,
        pluginId: 'approvals',
        approvalId,
        allowed,
        reason: allowed ? '测试批准' : '测试拒绝',
      }),
    decideAndWait: (approvalId, allowed) => {
      const payload = {
        type: APPROVAL_DECISION_EVENT,
        pluginId: 'approvals',
        approvalId,
        allowed,
        reason: allowed ? '测试批准' : '测试拒绝',
      };
      events.push({ event: APPROVAL_DECISION_EVENT, payload });
      return Promise.all(
        [...(listeners.get(APPROVAL_DECISION_EVENT) ?? [])].map((handler) =>
          Promise.resolve(handler(payload)),
        ),
      ).then(() => undefined);
    },
    dispose: async () => {
      for (const dispose of localDisposers.splice(0)) await dispose();
    },
    listeners: () => [...listeners.values()].reduce((total, list) => total + list.length, 0),
  };
  disposers.push(() => harness.dispose());
  return harness;
}

async function makeApprovalHarness(taskId: string) {
  const { scratch, repoPath } = makeRepo();
  const { worktrees } = makeStore();
  const harness = await makeHarness(join(scratch, 'data'), worktrees);
  await harness.command({
    op: 'create',
    taskId,
    memberId: '陈默',
    repoPath,
    allowedPaths: ['src/**'],
  });
  return { harness, worktrees, row: worktrees.getByTask(taskId)! };
}

function memberApprovalCard(worktreePath: string, overrides: Record<string, unknown> = {}) {
  return {
    approvalId: 'approval-action',
    id: 'card-approval-action',
    source: 'member',
    status: 'pending',
    workCopy: worktreePath,
    reversible: true,
    command: '执行审批动作',
    title: '推送分支',
    toolKind: 'execute',
    memberId: '陈默',
    ...overrides,
  };
}

afterEach(() => {
  for (const dispose of disposers.splice(0)) {
    void Promise.resolve(dispose()).catch(() => undefined);
  }
  for (const store of openedStores.splice(0)) store.close();
  for (const dir of temporaryDirs.splice(0)) removeTempDirSync(dir);
  configureGitDeps({ exec: controlledExec, fs: controlledFs });
  configurePathDeps({ exec: controlledExec, fs: controlledFs });
  configureStateDeps({ exists: controlledFs.exists });
});

describe('工作副本撤销快照', () => {
  it('纯判据只认快照、窗口、仍在的副本和没被改过的文件', () => {
    const row = { id: 'wt-1', worktreePath: join(tmpdir(), 'wtu-pure'), status: 'active' };
    const entry = {
      state: 'available',
      reason: '',
      deadline: Date.now() + 1000,
      worktreeId: 'wt-1',
      path: join(row.worktreePath, 'src', 'a.ts'),
      afterHash: undo.sha256('新内容'),
    };
    expect(undo.canUndoWrite({ entry, row, currentText: '新内容' })).toEqual({
      ok: true,
      reason: '',
    });
    expect(undo.canUndoWrite({ entry, row, currentText: '用户改过' }).reason).toContain(
      '文件后来又被改过',
    );
    const gone = undo.canUndoWrite({ entry, row, currentText: null }).reason;
    expect(gone).toContain('文件已经不在了');
    // 「不能撤回」是登记过的旧叫法（文案检查 RETIRED_NAMES），句子里说成「没法撤回」。
    expect(gone).toContain('没法撤回');
    expect(gone).not.toContain('不能撤回');
    expect(
      undo.canUndoWrite({
        entry: { ...entry, state: 'merged', reason: '已合并' },
        row,
        currentText: '新内容',
      }).ok,
    ).toBe(false);
    expect(
      undo.canUndoWrite({
        entry,
        row: { ...row, status: 'merged' },
        currentText: '新内容',
      }).reason,
    ).toContain('已并回');
    expect(undo.classifyWrite(null).kind).toBe('create');
    expect(undo.classifyWrite('旧内容').kind).toBe('overwrite');
    expect(undo.undoImpact({ kind: 'create' })).toContain('删除本次新建');
    expect(undo.snapshotTooLarge('x'.repeat(257 * 1024))).toBe(true);
    expect(undo.isTextSnapshotSafe('正常文字')).toBe(true);
    expect(undo.isTextSnapshotSafe('坏字符\ufffd')).toBe(false);
  });

  it('写入留快照，撤销先出审批卡；拒绝不留痕，批准后恢复上一版', async () => {
    const { scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wtu-approve',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtu-approve');
    expect(row).not.toBeNull();

    const target = join(row!.worktreePath, 'src', 'created.ts');
    await harness.command({ op: 'write', taskId: 'wtu-approve', path: target, text: '第一版\n' });
    const entry = worktrees.listUndo().find((item) => item.relativePath === 'src/created.ts');
    expect(entry?.kind).toBe('create');
    expect(entry?.state).toBe('available');
    expect(existsSync(target)).toBe(true);
    expect(
      harness
        .states('write')
        .at(-1)
        ?.undoHistory?.some((item) => item.id === entry?.id),
    ).toBe(true);

    const first = harness.command({ op: 'undoWrite', id: entry!.id });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(1));
    const rejected = harness.approvalCards().at(-1)!;
    expect(rejected.card).toMatchObject({
      category: 'delete',
      type: 'approval',
      reversible: true,
      sessionSkipAvailable: false,
      workCopy: row!.worktreePath,
    });
    expect(rejected.card['paths']).toEqual([target]);
    harness.decide(rejected.approvalId, false);
    await first;
    expect(existsSync(target)).toBe(true);
    expect(harness.states('undoWrite').at(-1)?.notice).toContain('审批没通过');

    const second = harness.command({ op: 'undoWrite', id: entry!.id });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(2));
    const approved = harness.approvalCards().at(-1)!;
    harness.decide(approved.approvalId, true);
    await second;
    expect(existsSync(target)).toBe(false);
    const after = worktrees.getUndo(entry!.id);
    expect(after?.state).toBe('undone');
    expect(after?.undoneAt).toBeTypeOf('number');
  });

  it('覆盖已有文件撤销回上一版，用户后续改动不覆盖', async () => {
    const { scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wtu-overwrite',
      memberId: '梁书',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtu-overwrite')!;
    const target = join(row.worktreePath, 'src', 'app.ts');
    const original = readFileSync(target, 'utf8');

    await harness.command({
      op: 'write',
      taskId: 'wtu-overwrite',
      path: target,
      text: '成员写的版本\n',
    });
    const entry = worktrees.listUndo().find((item) => item.relativePath === 'src/app.ts')!;
    expect(entry.kind).toBe('overwrite');
    expect(entry.beforeText).toBe(original);

    writeFileSync(target, '用户后来改的版本\n', 'utf8');
    await harness.command({ op: 'undoWrite', id: entry.id });
    expect(harness.states('undoWrite').at(-1)?.errors.join('\n')).toContain('文件后来又被改过');
    expect(readFileSync(target, 'utf8')).toBe('用户后来改的版本\n');

    await harness.command({
      op: 'write',
      taskId: 'wtu-overwrite',
      path: target,
      text: '第二次写\n',
    });
    const second = worktrees.listUndo()[0]!;
    const pending = harness.command({ op: 'undoWrite', id: second.id });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(1));
    harness.decide(harness.approvalCards().at(-1)!.approvalId, true);
    await pending;
    expect(readFileSync(target, 'utf8')).toBe('用户后来改的版本\n');
    expect(worktrees.getUndo(second.id)?.state).toBe('undone');
  });

  it('合并后条目标成已并入主线，不再给回滚按钮', async () => {
    const { scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wtu-merged',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtu-merged')!;
    const target = join(row.worktreePath, 'src', 'app.ts');
    await harness.command({
      op: 'write',
      taskId: 'wtu-merged',
      path: target,
      text: 'export const merged = true;\n',
    });
    const entry = worktrees.listUndo()[0]!;
    execFileSync('git', ['add', '.'], { cwd: row.worktreePath });
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'task'],
      { cwd: row.worktreePath },
    );

    await harness.command({ op: 'merge', taskId: 'wtu-merged', targetBranch: 'main' });
    expect(harness.states('merge').at(-1)?.errors).toEqual([]);
    expect(worktrees.getUndo(entry.id)?.state).toBe('merged');
    expect(
      harness
        .states('merge')
        .at(-1)
        ?.undoHistory?.find((item) => item.id === entry.id)?.state,
    ).toBe('merged');

    await harness.command({ op: 'undoWrite', id: entry.id });
    expect(harness.states('undoWrite').at(-1)?.errors.join('\n')).toContain('已并回原项目');
    expect(harness.approvalCards()).toEqual([]);
    expect(readFileSync(join(repoPath, 'src', 'app.ts'), 'utf8')).toContain('merged');
  }, 30_000);

  it('卸载时收掉等审批的 promise 和监听，不留悬挂资源', async () => {
    const { scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wtu-unload',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtu-unload')!;
    const target = join(row.worktreePath, 'src', 'unload.ts');
    await harness.command({ op: 'write', taskId: 'wtu-unload', path: target, text: 'v1\n' });
    const entry = worktrees.listUndo()[0]!;
    expect(harness.listeners()).toBeGreaterThan(0);

    const pending = harness.command({ op: 'undoWrite', id: entry.id });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(1));
    await harness.dispose();
    await pending;
    expect(harness.listeners()).toBe(0);
    expect(existsSync(target)).toBe(true);
    expect(harness.states('undoWrite').at(-1)?.notice).toContain('审批没通过');
  });

  it('bash 改的文件能回到调用前检查点，删掉的文件能恢复', async () => {
    const { scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wtu-bash',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtu-bash')!;
    const target = join(row.worktreePath, 'src', 'app.ts');
    const original = readFileSync(target, 'utf8');
    const initial = worktrees.listUndo().find((entry) => undo.isCheckpointRecord(entry));
    expect(initial).toBeDefined();

    await harness.command({
      op: 'checkpoint',
      taskId: 'wtu-bash',
      memberId: '陈默',
      tool: 'bash',
      label: 'bash 改文件前',
    });
    const checkpoint = worktrees
      .listUndo()
      .find((entry) => undo.isCheckpointRecord(entry) && entry.memberId === '陈默')!;
    writeFileSync(target, 'bash 改过的版本\n', 'utf8');
    await harness.command({ op: 'previewUndoCheckpoint', id: checkpoint.id });
    const preview = harness.states('previewUndoCheckpoint').at(-1)?.undoPreview;
    expect(preview).toMatchObject({
      checkpointId: checkpoint.id,
      files: ['src/app.ts'],
      requiresApproval: true,
      blocked: false,
    });

    const pending = harness.command({
      op: 'undoCheckpoint',
      id: checkpoint.id,
      expectedCurrentTree: preview!.expectedCurrentTree,
    });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(1), {
      timeout: 10_000,
    });
    expect(harness.states('undoCheckpoint')).toEqual([]);
    harness.decide(harness.approvalCards().at(-1)!.approvalId, true);
    await pending;
    expect(readFileSync(target, 'utf8')).toBe(original);

    await harness.command({
      op: 'checkpoint',
      taskId: 'wtu-bash',
      memberId: '梁书',
      tool: 'git',
      label: 'git 删除文件前',
    });
    const beforeDelete = worktrees
      .listUndo()
      .find((entry) => undo.isCheckpointRecord(entry) && entry.memberId === '梁书')!;
    rmSync(target);
    await harness.command({ op: 'previewUndoCheckpoint', id: beforeDelete.id });
    const deletePreview = harness.states('previewUndoCheckpoint').at(-1)?.undoPreview;
    expect(deletePreview?.files).toContain('src/app.ts');
    const restore = harness.command({
      op: 'undoCheckpoint',
      id: beforeDelete.id,
      expectedCurrentTree: deletePreview!.expectedCurrentTree,
    });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(2), {
      timeout: 10_000,
    });
    harness.decide(harness.approvalCards().at(-1)!.approvalId, true);
    await restore;
    expect(readFileSync(target, 'utf8')).toBe(original);
  }, 30_000);

  it('选中较早检查点会把中间多步一起撤掉', async () => {
    const { scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wtu-multi',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtu-multi')!;
    const target = join(row.worktreePath, 'src', 'app.ts');
    const original = readFileSync(target, 'utf8');

    await harness.command({
      op: 'checkpoint',
      taskId: 'wtu-multi',
      memberId: '陈默',
      tool: 'bash',
      label: '第一步前',
    });
    const first = worktrees
      .listUndo()
      .find((entry) => undo.isCheckpointRecord(entry) && entry.memberId === '陈默')!;
    writeFileSync(target, '第一步\n', 'utf8');
    await harness.command({
      op: 'checkpoint',
      taskId: 'wtu-multi',
      memberId: '梁书',
      tool: 'git',
      label: '第二步前',
    });
    const second = worktrees
      .listUndo()
      .find((entry) => undo.isCheckpointRecord(entry) && entry.memberId === '梁书')!;
    writeFileSync(target, '第二步\n', 'utf8');
    writeFileSync(join(row.worktreePath, 'src', 'new.ts'), '第二步新建\n', 'utf8');

    await harness.command({ op: 'previewUndoCheckpoint', id: first.id });
    const preview = harness.states('previewUndoCheckpoint').at(-1)?.undoPreview;
    expect(preview?.files).toEqual(['src/app.ts', 'src/new.ts']);
    const pending = harness.command({
      op: 'undoCheckpoint',
      id: first.id,
      expectedCurrentTree: preview!.expectedCurrentTree,
    });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(1), {
      timeout: 10_000,
    });
    expect(harness.states('undoCheckpoint')).toEqual([]);
    harness.decide(harness.approvalCards().at(-1)!.approvalId, true);
    await pending;
    expect(readFileSync(target, 'utf8')).toBe(original);
    expect(existsSync(join(row.worktreePath, 'src', 'new.ts'))).toBe(false);
    expect(worktrees.getUndo(second.id)?.state).toBe('undone');
  }, 30_000);

  it('预览后文件又被改过会冲突拒绝，不覆盖新内容', async () => {
    const { scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wtu-conflict',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtu-conflict')!;
    const target = join(row.worktreePath, 'src', 'app.ts');
    await harness.command({
      op: 'checkpoint',
      taskId: 'wtu-conflict',
      tool: 'bash',
      label: '冲突测试前',
    });
    const checkpoint = worktrees.listUndo().find((entry) => undo.isCheckpointRecord(entry))!;
    writeFileSync(target, '第一次改\n', 'utf8');
    await harness.command({ op: 'previewUndoCheckpoint', id: checkpoint.id });
    const preview = harness.states('previewUndoCheckpoint').at(-1)?.undoPreview;
    writeFileSync(target, '预览后别人又改\n', 'utf8');
    await harness.command({
      op: 'undoCheckpoint',
      id: checkpoint.id,
      expectedCurrentTree: preview!.expectedCurrentTree,
    });
    expect(harness.states('undoCheckpoint').at(-1)?.errors.join('\n')).toContain(
      '文件后来又被改过',
    );
    expect(harness.approvalCards()).toEqual([]);
    expect(readFileSync(target, 'utf8')).toBe('预览后别人又改\n');
  }, 30_000);

  it('推送等动作明确标不可撤回，并且挡住回到更早检查点', async () => {
    const { scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wtu-irreversible',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtu-irreversible')!;
    const checkpoint = worktrees.listUndo().find((entry) => undo.isCheckpointRecord(entry))!;
    await harness.command({
      op: 'recordNonUndoable',
      taskId: 'wtu-irreversible',
      memberId: '梁书',
      tool: 'git-push',
      label: '推送 main 到远端',
      reason: '不可撤回：远端提交已经发送',
      paths: [join(row.repoPath, '.git')],
    });
    const item = harness
      .states('recordNonUndoable')
      .at(-1)
      ?.undoHistory?.find((entry) => entry.tool === 'git-push');
    expect(item).toMatchObject({
      kind: 'external',
      state: 'stale',
      undoable: false,
      label: '推送 main 到远端',
    });
    expect(item?.impact).toContain('不可撤回');

    writeFileSync(join(row.worktreePath, 'src', 'app.ts'), '推送前的工作\n', 'utf8');
    await harness.command({ op: 'previewUndoCheckpoint', id: checkpoint.id });
    const preview = harness.states('previewUndoCheckpoint').at(-1)?.undoPreview;
    expect(preview).toMatchObject({ blocked: true });
    expect(preview?.reason).toContain('远端提交已经发送');
    await harness.command({
      op: 'undoCheckpoint',
      id: checkpoint.id,
      expectedCurrentTree: preview!.expectedCurrentTree,
    });
    expect(harness.states('undoCheckpoint').at(-1)?.errors.join('\n')).toContain(
      '远端提交已经发送',
    );
    expect(harness.approvalCards()).toEqual([]);
  }, 30_000);

  it('成员审批放行前自动打检查点，路径大小写和斜杠写法不影响匹配', async () => {
    const { harness, worktrees, row } = await makeApprovalHarness('wtu-approval-checkpoint');
    const before = worktrees.listUndo().length;
    const approvalId = 'approval-checkpoint';
    harness.approvalState([
      memberApprovalCard(row.worktreePath.toUpperCase().replace(/\\/g, '/'), { approvalId }),
    ]);

    await harness.decideAndWait(approvalId, true);

    expect(worktrees.listUndo()).toHaveLength(before + 1);
    const checkpoint = worktrees
      .listUndo()
      .find((entry) => undo.toCheckpointItem(entry)?.['label'] === '审批通过前：推送分支')!;
    expect(undo.toCheckpointItem(checkpoint)).toMatchObject({
      label: '审批通过前：推送分支',
      tool: 'execute',
      memberId: '陈默',
    });
    expect(harness.states('approval')).toHaveLength(1);

    await harness.decideAndWait(approvalId, true);
    expect(worktrees.listUndo()).toHaveLength(before + 1);
  }, 30_000);

  it('审批卡没有标题时用命令前 30 个字作为检查点标签', async () => {
    const { harness, worktrees, row } = await makeApprovalHarness('wtu-approval-command-label');
    const before = worktrees.listUndo().length;
    const approvalId = 'approval-command-label';
    const command = 'abcdefghijklmnopqrstuvwxyz1234567890';
    harness.approvalState([
      memberApprovalCard(row.worktreePath, { approvalId, title: '', command }),
    ]);

    await harness.decideAndWait(approvalId, true);

    expect(worktrees.listUndo()).toHaveLength(before + 1);
    const checkpoint = worktrees
      .listUndo()
      .find(
        (entry) =>
          undo.toCheckpointItem(entry)?.['label'] === '审批通过前：abcdefghijklmnopqrstuvwxyz1234',
      );
    expect(checkpoint).toBeDefined();
  }, 30_000);

  it('审批卡的工作副本对不上时不打检查点', async () => {
    const { harness, worktrees, row } = await makeApprovalHarness('wtu-approval-no-match');
    const before = worktrees.listUndo().length;
    const approvalId = 'approval-no-match';
    harness.approvalState([
      memberApprovalCard(join(row.worktreePath, 'not-a-worktree'), { approvalId }),
    ]);

    await harness.decideAndWait(approvalId, true);

    expect(worktrees.listUndo()).toHaveLength(before);
    expect(harness.states('approval')).toEqual([]);
  }, 30_000);

  it('审批被拒绝时既不打检查点也不登记不可撤回动作', async () => {
    const { harness, worktrees, row } = await makeApprovalHarness('wtu-approval-rejected');
    const before = worktrees.listUndo().length;
    const approvalId = 'approval-rejected';
    harness.approvalState([
      memberApprovalCard(row.worktreePath, { approvalId, reversible: false }),
    ]);

    await harness.decideAndWait(approvalId, false);

    expect(worktrees.listUndo()).toHaveLength(before);
    expect(harness.states('approval')).toEqual([]);
  }, 30_000);

  it('不可撤回的成员动作放行后登记到撤回清单', async () => {
    const { harness, worktrees, row } = await makeApprovalHarness('wtu-approval-irreversible');
    const before = worktrees.listUndo().length;
    const approvalId = 'approval-irreversible';
    harness.approvalState([
      memberApprovalCard(row.worktreePath, {
        approvalId,
        reversible: false,
        title: '推送 main 到远端',
        toolKind: 'execute',
      }),
    ]);

    await harness.decideAndWait(approvalId, true);

    expect(worktrees.listUndo()).toHaveLength(before + 2);
    const state = harness.states('approval').at(-1);
    expect(
      state?.checkpoints?.find((entry) => entry.label === '审批通过前：推送 main 到远端'),
    ).toMatchObject({ tool: 'execute' });
    const irreversible = state?.undoHistory?.find(
      (entry) => entry.label === '审批通过前：推送 main 到远端',
    );
    expect(irreversible).toMatchObject({
      tool: 'execute',
      kind: 'external',
      state: 'stale',
      undoable: false,
    });
    expect(irreversible?.impact).toContain('不可撤回');
  }, 30_000);

  it('插件卸载后不再响应审批状态和放行决定', async () => {
    const { harness, worktrees, row } = await makeApprovalHarness('wtu-approval-disposed');
    const before = worktrees.listUndo().length;
    const approvalId = 'approval-disposed';
    harness.approvalState([memberApprovalCard(row.worktreePath, { approvalId })]);

    await harness.dispose();
    await harness.decideAndWait(approvalId, true);

    expect(harness.listeners()).toBe(0);
    expect(worktrees.listUndo()).toHaveLength(before);
    expect(harness.states('approval')).toEqual([]);
  }, 30_000);

  it('按时间找恢复点时取这个时间点之前最新的一条', async () => {
    const { scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wtu-before-latest',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtu-before-latest')!;
    await harness.command({
      op: 'checkpoint',
      taskId: 'wtu-before-latest',
      tool: 'bash',
      label: '第一步前',
    });
    await harness.command({
      op: 'checkpoint',
      taskId: 'wtu-before-latest',
      tool: 'bash',
      label: '第二步前',
    });
    const checkpoints = worktrees
      .listUndo()
      .filter((entry) => undo.isCheckpointRecord(entry))
      .sort((left, right) => left.createdAt - right.createdAt);
    const first = checkpoints.at(-2)!;
    const second = checkpoints.at(-1)!;

    await harness.command({
      op: 'findCheckpointBefore',
      worktreeId: row.id,
      at: second.createdAt,
    });
    expect(harness.states('findCheckpointBefore').at(-1)?.checkpointBefore).toEqual({
      id: second.id,
      label: '第二步前',
      createdAt: second.createdAt,
    });

    await harness.command({ op: 'findCheckpointBefore', worktreeId: row.id, at: first.createdAt });
    const earlier = harness.states('findCheckpointBefore').at(-1)?.checkpointBefore;
    expect(earlier?.id).toBe(first.id);
    expect(earlier?.label).toBe('第一步前');

    // 给副本目录也能找同一个副本。
    await harness.command({
      op: 'findCheckpointBefore',
      cwd: row.worktreePath,
      at: second.createdAt,
    });
    expect(harness.states('findCheckpointBefore').at(-1)?.checkpointBefore?.id).toBe(second.id);
  }, 30_000);

  it('时间点早于所有恢复点时回一句原因', async () => {
    const { scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wtu-before-none',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtu-before-none')!;
    const earliest = worktrees
      .listUndo()
      .filter((entry) => undo.isCheckpointRecord(entry))
      .sort((left, right) => left.createdAt - right.createdAt)[0]!;

    await harness.command({
      op: 'findCheckpointBefore',
      worktreeId: row.id,
      at: earliest.createdAt - 1,
    });
    const state = harness.states('findCheckpointBefore').at(-1)?.checkpointBefore;
    expect(state?.id).toBeUndefined();
    expect(state?.reason).toBe('这句之前没有打过恢复点');
  }, 30_000);

  it('找恢复点时跳过过期和撤过的条目', async () => {
    const { scratch, repoPath } = makeRepo();
    const { store, worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wtu-before-skip',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtu-before-skip')!;
    for (const label of ['还能用的恢复点', '过期了的恢复点', '撤过的恢复点']) {
      await harness.command({ op: 'checkpoint', taskId: 'wtu-before-skip', tool: 'bash', label });
    }
    const byLabel = (label: string) =>
      worktrees.listUndo().find((entry) => undo.toCheckpointItem(entry)?.['label'] === label)!;
    const usable = byLabel('还能用的恢复点');
    const expired = byLabel('过期了的恢复点');
    const revoked = byLabel('撤过的恢复点');
    store.db
      .prepare('UPDATE worktree_undo_entries SET deadline = ? WHERE id = ?')
      .run(expired.createdAt, expired.id);
    worktrees.updateUndo(revoked.id, {
      state: 'undone',
      reason: '已经撤回过',
      undoneAt: Date.now(),
    });

    await harness.command({ op: 'findCheckpointBefore', worktreeId: row.id, at: Date.now() });
    expect(harness.states('findCheckpointBefore').at(-1)?.checkpointBefore).toMatchObject({
      id: usable.id,
      label: '还能用的恢复点',
    });

    // 全过期以后只能给原因，不拿过期或撤过的顶上。
    const now = Date.now();
    store.db
      .prepare('UPDATE worktree_undo_entries SET deadline = ? WHERE worktree_id = ?')
      .run(now - 1000, row.id);
    await harness.command({ op: 'findCheckpointBefore', worktreeId: row.id, at: now });
    expect(harness.states('findCheckpointBefore').at(-1)?.checkpointBefore?.reason).toBe(
      '这句之前的恢复点已经撤回过，不能再用',
    );
    worktrees.updateUndo(revoked.id, { state: 'available', reason: '', undoneAt: null });
    await harness.command({ op: 'findCheckpointBefore', worktreeId: row.id, at: now });
    expect(harness.states('findCheckpointBefore').at(-1)?.checkpointBefore?.reason).toBe(
      '恢复点超过 24 小时已经失效',
    );
  }, 30_000);

  it('带 messageId 打的点按 messageId 找得到，两句话各取各的', async () => {
    const { scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wtu-msg-two',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtu-msg-two')!;
    await harness.command({
      op: 'checkpoint',
      taskId: 'wtu-msg-two',
      tool: 'bash',
      label: '第一句前',
      messageId: 'msg-first',
    });
    await harness.command({
      op: 'checkpoint',
      taskId: 'wtu-msg-two',
      tool: 'bash',
      label: '第二句前',
      messageId: 'msg-second',
    });
    const byLabel = (label: string) =>
      worktrees.listUndo().find((entry) => undo.toCheckpointItem(entry)?.['label'] === label)!;
    const first = byLabel('第一句前');
    const second = byLabel('第二句前');
    expect(checkpointMeta(first)['messageId']).toBe('msg-first');
    expect(checkpointMeta(second)['messageId']).toBe('msg-second');

    await harness.command({
      op: 'findCheckpointForMessage',
      worktreeId: row.id,
      messageId: 'msg-first',
    });
    expect(harness.states('findCheckpointForMessage').at(-1)?.checkpointForMessage).toEqual({
      id: first.id,
      label: '第一句前',
      createdAt: first.createdAt,
    });

    // 给副本目录也能找同一个副本。
    await harness.command({
      op: 'findCheckpointForMessage',
      cwd: row.worktreePath,
      messageId: 'msg-second',
    });
    expect(harness.states('findCheckpointForMessage').at(-1)?.checkpointForMessage).toMatchObject({
      id: second.id,
      label: '第二句前',
    });
  }, 30_000);

  it('钉在这句话上的恢复点用过、过期各回一句原因', async () => {
    const { scratch, repoPath } = makeRepo();
    const { store, worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wtu-msg-stale',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtu-msg-stale')!;
    for (const [label, messageId] of [
      ['用过的点', 'msg-used'],
      ['过期的点', 'msg-expired'],
    ] as const) {
      await harness.command({
        op: 'checkpoint',
        taskId: 'wtu-msg-stale',
        tool: 'bash',
        label,
        messageId,
      });
    }
    const byLabel = (label: string) =>
      worktrees.listUndo().find((entry) => undo.toCheckpointItem(entry)?.['label'] === label)!;
    const used = byLabel('用过的点');
    const expired = byLabel('过期的点');
    worktrees.updateUndo(used.id, { state: 'undone', reason: '已经撤回过', undoneAt: Date.now() });
    store.db
      .prepare('UPDATE worktree_undo_entries SET deadline = ? WHERE id = ?')
      .run(expired.createdAt, expired.id);

    await harness.command({
      op: 'findCheckpointForMessage',
      worktreeId: row.id,
      messageId: 'msg-used',
    });
    expect(harness.states('findCheckpointForMessage').at(-1)?.checkpointForMessage?.reason).toBe(
      '这个恢复点已经用过',
    );

    await harness.command({
      op: 'findCheckpointForMessage',
      worktreeId: row.id,
      messageId: 'msg-expired',
    });
    expect(harness.states('findCheckpointForMessage').at(-1)?.checkpointForMessage?.reason).toBe(
      '恢复点已超过 24 小时',
    );

    // 副本放弃以后，这句话钉住的恢复点也退不了。
    worktrees.setStatus(row.id, 'discarded');
    await harness.command({
      op: 'findCheckpointForMessage',
      worktreeId: row.id,
      messageId: 'msg-expired',
    });
    expect(harness.states('findCheckpointForMessage').at(-1)?.checkpointForMessage?.reason).toBe(
      '这个工作副本已经并回或放弃',
    );
  }, 30_000);

  it('没带 messageId 的旧恢复点按 messageId 找不到', async () => {
    const { scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wtu-msg-none',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtu-msg-none')!;
    await harness.command({
      op: 'checkpoint',
      taskId: 'wtu-msg-none',
      tool: 'bash',
      label: '没钉句子的点',
    });
    const legacy = worktrees
      .listUndo()
      .find((entry) => undo.toCheckpointItem(entry)?.['label'] === '没钉句子的点')!;
    expect(checkpointMeta(legacy)['messageId']).toBeUndefined();

    await harness.command({
      op: 'findCheckpointForMessage',
      worktreeId: row.id,
      messageId: 'msg-unknown',
    });
    const state = harness.states('findCheckpointForMessage').at(-1)?.checkpointForMessage;
    expect(state?.id).toBeUndefined();
    expect(state?.reason).toBe('这句之前没有恢复点');
  }, 30_000);

  it('不给副本也按 messageId 在所有副本里找得到', async () => {
    const { scratch, repoPath } = makeRepo();
    const { repoPath: otherRepoPath } = makeRepo();
    const { worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    for (const [taskId, path] of [
      ['wtu-msg-all-a', repoPath],
      ['wtu-msg-all-b', otherRepoPath],
    ] as const) {
      await harness.command({
        op: 'create',
        taskId,
        memberId: '陈默',
        repoPath: path,
        allowedPaths: ['src/**'],
      });
    }
    await harness.command({
      op: 'checkpoint',
      taskId: 'wtu-msg-all-a',
      tool: 'bash',
      label: '甲副本第一句前',
      messageId: 'msg-a',
    });
    await harness.command({
      op: 'checkpoint',
      taskId: 'wtu-msg-all-b',
      tool: 'bash',
      label: '乙副本第一句前',
      messageId: 'msg-b',
    });
    const byLabel = (label: string) =>
      worktrees.listUndo().find((entry) => undo.toCheckpointItem(entry)?.['label'] === label)!;
    const first = byLabel('甲副本第一句前');
    const second = byLabel('乙副本第一句前');

    // 重启后会话工作目录没了、副本编号也没传，照样按 messageId 落到那一个副本上。
    await harness.command({ op: 'findCheckpointForMessage', messageId: 'msg-a' });
    expect(harness.states('findCheckpointForMessage').at(-1)?.checkpointForMessage).toEqual({
      id: first.id,
      label: '甲副本第一句前',
      createdAt: first.createdAt,
    });

    await harness.command({ op: 'findCheckpointForMessage', messageId: 'msg-b' });
    expect(harness.states('findCheckpointForMessage').at(-1)?.checkpointForMessage).toMatchObject({
      id: second.id,
      label: '乙副本第一句前',
    });

    await harness.command({ op: 'findCheckpointForMessage', messageId: 'msg-nope' });
    expect(harness.states('findCheckpointForMessage').at(-1)?.checkpointForMessage?.reason).toBe(
      '这句之前没有恢复点',
    );
  }, 30_000);

  it('状态事件带撤销清单，契约守卫认新条目', () => {
    const { store } = makeStore();
    const columns = store.db
      .prepare("SELECT name FROM pragma_table_info('worktree_undo_entries')")
      .all()
      .map((item) => (item as { name: string }).name);
    expect(columns).toContain('before_hash');
    expect(columns).toContain('after_hash');
    expect(columns).toContain('deadline');

    const event = {
      type: WORKTREES_STATE_EVENT,
      pluginId: 'worktrees',
      state: {
        rows: [],
        op: 'undoWrite',
        errors: [],
        undoHistory: [
          {
            id: 'wtu-1',
            worktreeId: 'wt-1',
            taskId: 'task',
            memberId: '陈默',
            path: '/copy/src/a.ts',
            relativePath: 'src/a.ts',
            label: '新建 src/a.ts',
            kind: 'create',
            risk: 'danger',
            state: 'available',
            reason: '',
            impact: '撤回会删除本次新建的文件',
            beforePreview: '',
            afterPreview: 'v1',
            createdAt: 1,
            deadline: 2,
            undoneAt: null,
          },
        ],
        notice: '已撤回',
      },
    };
    const parsed = parseWorktreesStateEvent(event);
    expect(parsed?.state.undoHistory?.[0]?.label).toBe('新建 src/a.ts');
    expect(parsed?.state.notice).toBe('已撤回');
    expect(
      parseWorktreesStateEvent({
        ...event,
        state: {
          ...event.state,
          checkpointForMessage: { id: 'cp-1', label: '第一句前', createdAt: 3 },
        },
      })?.state.checkpointForMessage,
    ).toEqual({ id: 'cp-1', label: '第一句前', createdAt: 3 });
    expect(
      parseWorktreesStateEvent({
        ...event,
        state: { ...event.state, checkpointForMessage: { reason: '这句之前没有恢复点' } },
      })?.state.checkpointForMessage,
    ).toEqual({ reason: '这句之前没有恢复点' });
    expect(
      parseWorktreesStateEvent({
        ...event,
        state: { ...event.state, checkpointForMessage: { id: '', label: '', createdAt: 3 } },
      }),
    ).toBeNull();
    expect(
      parseWorktreesStateEvent({ ...event, state: { ...event.state, undoHistory: [{}] } }),
    ).toBeNull();
  });

  it('状态事件带撤回总数和页起点，契约守卫把两个数都留住', () => {
    const event = {
      type: WORKTREES_STATE_EVENT,
      pluginId: 'worktrees',
      state: {
        rows: [],
        op: 'undoWrite',
        errors: [],
        undoHistory: [
          {
            id: 'wtu-1',
            worktreeId: 'wt-1',
            taskId: 'task',
            memberId: '陈默',
            path: '/copy/src/a.ts',
            relativePath: 'src/a.ts',
            label: '新建 src/a.ts',
            kind: 'create',
            risk: 'danger',
            state: 'available',
            reason: '',
            impact: '撤回会删除本次新建的文件',
            beforePreview: '',
            afterPreview: 'v1',
            createdAt: 1,
            deadline: 2,
            undoneAt: null,
          },
        ],
        undoTotal: 250,
        undoOffset: 200,
      },
    };
    const parsed = parseWorktreesStateEvent(event);
    expect(parsed?.state.undoHistory?.[0]?.label).toBe('新建 src/a.ts');
    expect(parsed?.state.undoTotal).toBe(250);
    expect(parsed?.state.undoOffset).toBe(200);

    const legacy = parseWorktreesStateEvent({
      ...event,
      state: { ...event.state, undoTotal: undefined, undoOffset: undefined },
    });
    expect(legacy?.state.undoHistory?.[0]?.label).toBe('新建 src/a.ts');
    expect('undoTotal' in (legacy?.state ?? {})).toBe(false);
    expect('undoOffset' in (legacy?.state ?? {})).toBe(false);

    // 数不对时不带这两个键，也不把整条状态判成 null
    const bad = parseWorktreesStateEvent({
      ...event,
      state: { ...event.state, undoTotal: -1, undoOffset: 1.5 },
    });
    expect(bad?.state.undoHistory?.[0]?.label).toBe('新建 src/a.ts');
    expect('undoTotal' in (bad?.state ?? {})).toBe(false);
    expect('undoOffset' in (bad?.state ?? {})).toBe(false);
  });
});

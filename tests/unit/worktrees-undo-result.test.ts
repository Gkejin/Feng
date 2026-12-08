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
  WORKTREES_STATE_EVENT,
  type WorktreeCheckpointItem,
  type WorktreeUndoItem,
  type WorktreeUndoPreview,
  type WorktreeUndoResult,
} from '../../packages/contracts/src/index';
import { createWorktreeStore, openStore, type Store } from '../../packages/store/src/index';

// 覆盖：plugins/worktrees 撤回结果的结构化字段 undoResult 与等批准期间的 pendingApprovalId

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
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}undo-result-repo-`),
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
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}undo-result-db-`),
  );
  temporaryDirs.push(scratch);
  const store = openStore(join(scratch, 'settings.db'), migrationsDir);
  openedStores.push(store);
  return { store, worktrees: createWorktreeStore(store) };
}

interface StateProbe {
  readonly op: string;
  readonly errors: readonly string[];
  readonly notice?: string;
  readonly undoResult?: WorktreeUndoResult;
  readonly undoHistory?: readonly WorktreeUndoItem[];
  readonly checkpoints?: readonly WorktreeCheckpointItem[];
  readonly undoPreview?: WorktreeUndoPreview;
}

interface Harness {
  command(payload: Record<string, unknown>): Promise<void>;
  states(op?: string): readonly StateProbe[];
  approvalCards(): readonly { approvalId: string; card: Record<string, unknown> }[];
  decide(approvalId: string, allowed: boolean): void;
  dispose(): Promise<void>;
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
    states: (op?: string) =>
      events
        .filter((item) => item.event === WORKTREES_STATE_EVENT)
        .map((item) => item.payload['state'] as StateProbe)
        .filter((state) => op === undefined || state.op === op),
    approvalCards: () =>
      events
        .filter((item) => item.event === APPROVAL_COMMAND_EVENT)
        .map((item) => item.payload as { op?: string; approvalId?: string })
        .filter((item) => item.op === 'enqueue')
        .map((item) => ({ approvalId: item.approvalId ?? '', card: {} })),
    decide: (approvalId, allowed) =>
      emit(APPROVAL_DECISION_EVENT, {
        type: APPROVAL_DECISION_EVENT,
        pluginId: 'approvals',
        approvalId,
        allowed,
        reason: allowed ? '测试批准' : '测试拒绝',
      }),
    dispose: async () => {
      for (const dispose of localDisposers.splice(0)) await dispose();
    },
  };
  disposers.push(() => harness.dispose());
  return harness;
}

async function setupOverwriteEntry() {
  const { scratch, repoPath } = makeRepo();
  const { worktrees } = makeStore();
  const harness = await makeHarness(join(scratch, 'data'), worktrees);
  await harness.command({
    op: 'create',
    taskId: 'wt-undo-result',
    memberId: '测试',
    repoPath,
    allowedPaths: ['src/**'],
  });
  const row = worktrees.getByTask('wt-undo-result');
  if (row === null) throw new Error('测试副本没建起来');
  const filePath = join(row.worktreePath, 'src', 'a.ts');
  writeFileSync(filePath, '新内容', 'utf8');
  const entryId = 'wtu-danger-entry';
  worktrees.insertUndo({
    id: entryId,
    worktreeId: row.id,
    taskId: row.taskId,
    memberId: '测试',
    path: filePath,
    relativePath: 'src/a.ts',
    kind: 'overwrite',
    risk: 'danger',
    state: 'available',
    reason: '',
    beforeText: '旧内容',
    afterText: '新内容',
    beforeHash: undo.sha256('旧内容'),
    afterHash: undo.sha256('新内容'),
    createdAt: Date.now(),
    deadline: Date.now() + 86_400_000,
    undoneAt: null,
  });
  return { harness, worktrees, row, entryId, filePath };
}

afterEach(async () => {
  for (const dispose of disposers.splice(0)) {
    await Promise.resolve(dispose()).catch(() => undefined);
  }
  for (const store of openedStores.splice(0)) {
    try {
      store.close();
    } catch {
      // 回归测试里可能已主动提前关库，这里跳过重复关闭。
    }
  }
  for (const dir of temporaryDirs.splice(0)) removeTempDirSync(dir);
  configureGitDeps({ exec: controlledExec, fs: controlledFs });
  configurePathDeps({ exec: controlledExec, fs: controlledFs });
  configureStateDeps({ exists: controlledFs.exists });
});

describe('撤回结果带结构化字段 undoResult', () => {
  it('成功撤回带 done，entryId 和 relativePath 对上', async () => {
    const { harness, entryId, filePath } = await setupOverwriteEntry();
    const command = harness.command({ op: 'undoWrite', id: entryId });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(1), { timeout: 10_000 });
    harness.decide(harness.approvalCards().at(-1)!.approvalId, true);
    await command;
    const result = harness.states('undoWrite').at(-1)!.undoResult;
    expect(result).toMatchObject({
      kind: 'done',
      entryId,
      relativePath: 'src/a.ts',
      reason: '',
    });
    expect(result?.resultId).toBeTypeOf('string');
    expect(readFileSync(filePath, 'utf8')).toBe('旧内容');
  });

  it('审批拒绝带 denied', async () => {
    const { harness, entryId } = await setupOverwriteEntry();
    const command = harness.command({ op: 'undoWrite', id: entryId });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(1), { timeout: 10_000 });
    harness.decide(harness.approvalCards().at(-1)!.approvalId, false);
    await command;
    expect(harness.states('undoWrite').at(-1)?.undoResult).toMatchObject({
      kind: 'denied',
      entryId,
      relativePath: 'src/a.ts',
      reason: '审批没通过，文件保持原样',
    });
  });

  it('记录不存在带 failed，reason 是中文整句', async () => {
    const { harness } = await setupOverwriteEntry();
    await harness.command({ op: 'undoWrite', id: '没有这条记录' });
    expect(harness.states('undoWrite').at(-1)?.undoResult).toMatchObject({
      kind: 'failed',
      entryId: '没有这条记录',
      reason: '找不到这条撤回记录',
    });
  });

  it('结果之后的下一次普通状态不再带 undoResult', async () => {
    const { harness, entryId } = await setupOverwriteEntry();
    const command = harness.command({ op: 'undoWrite', id: entryId });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(1), { timeout: 10_000 });
    harness.decide(harness.approvalCards().at(-1)!.approvalId, true);
    await command;
    expect(harness.states('undoWrite').at(-1)?.undoResult).toBeDefined();
    await harness.command({ op: 'undoHistoryPage', offset: 0 });
    expect(harness.states('undoHistoryPage').at(-1)?.undoResult).toBeUndefined();
  });

  it('两次结果的 resultId 不同', async () => {
    const { harness, entryId } = await setupOverwriteEntry();
    const first = harness.command({ op: 'undoWrite', id: entryId });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(1), { timeout: 10_000 });
    harness.decide(harness.approvalCards().at(-1)!.approvalId, false);
    await first;
    const firstId = harness.states('undoWrite').at(-1)!.undoResult!.resultId;
    const second = harness.command({ op: 'undoWrite', id: entryId });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(2), { timeout: 10_000 });
    harness.decide(harness.approvalCards().at(-1)!.approvalId, true);
    await second;
    const secondId = harness.states('undoWrite').at(-1)!.undoResult!.resultId;
    expect(firstId).not.toBe(secondId);
  });

  it('等批准期间那条撤回记录带 pendingApprovalId 且等于审批卡编号，有结果后没了', async () => {
    const { harness, entryId } = await setupOverwriteEntry();
    const command = harness.command({ op: 'undoWrite', id: entryId });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(1), { timeout: 10_000 });
    const approvalId = harness.approvalCards().at(-1)!.approvalId;
    const during = harness.states('undoApprovalPending').at(-1)!;
    expect(during.undoHistory?.find((item) => item.id === entryId)?.pendingApprovalId).toBe(
      approvalId,
    );
    harness.decide(approvalId, true);
    await command;
    await harness.command({ op: 'undoHistoryPage', offset: 0 });
    const after = harness.states('undoHistoryPage').at(-1)!;
    expect(
      after.undoHistory?.find((item) => item.id === entryId)?.pendingApprovalId,
    ).toBeUndefined();
  });

  it('回到恢复点等批准时恢复点条目同样带 pendingApprovalId', async () => {
    const { scratch, repoPath } = makeRepo();
    const { worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wt-undo-cp',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wt-undo-cp')!;
    await harness.command({
      op: 'checkpoint',
      taskId: 'wt-undo-cp',
      memberId: '陈默',
      tool: 'bash',
      label: '改文件前',
    });
    const checkpoint = worktrees
      .listUndo()
      .find((entry) => undo.isCheckpointRecord(entry) && entry.memberId === '陈默')!;
    const target = join(row.worktreePath, 'src', 'app.ts');
    writeFileSync(target, '改过的内容\n', 'utf8');
    await harness.command({ op: 'previewUndoCheckpoint', id: checkpoint.id });
    const preview = harness.states('previewUndoCheckpoint').at(-1)!.undoPreview!;
    const command = harness.command({
      op: 'undoCheckpoint',
      id: checkpoint.id,
      expectedCurrentTree: preview.expectedCurrentTree,
    });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(1), { timeout: 10_000 });
    const approvalId = harness.approvalCards().at(-1)!.approvalId;
    const during = harness.states('undoApprovalPending').at(-1)!;
    expect(during.checkpoints?.find((item) => item.id === checkpoint.id)?.pendingApprovalId).toBe(
      approvalId,
    );
    harness.decide(approvalId, true);
    await command;
    await harness.command({ op: 'undoHistoryPage', offset: 0 });
    const after = harness.states('undoHistoryPage').at(-1)!;
    expect(
      after.checkpoints?.find((item) => item.id === checkpoint.id)?.pendingApprovalId,
    ).toBeUndefined();
  }, 30_000);

  it('在途 undoCheckpoint 期间卸载插件并关库：不抛 statement has been finalized', async () => {
    const { scratch, repoPath } = makeRepo();
    const { store, worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wt-undo-cp-close',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wt-undo-cp-close')!;
    await harness.command({
      op: 'checkpoint',
      taskId: 'wt-undo-cp-close',
      memberId: '陈默',
      tool: 'bash',
      label: '改文件前',
    });
    const checkpoint = worktrees
      .listUndo()
      .find((entry) => undo.isCheckpointRecord(entry) && entry.memberId === '陈默')!;
    writeFileSync(join(row.worktreePath, 'src', 'app.ts'), '改过的内容\n', 'utf8');
    await harness.command({ op: 'previewUndoCheckpoint', id: checkpoint.id });
    const preview = harness.states('previewUndoCheckpoint').at(-1)!.undoPreview!;

    // 发起异步 undoCheckpoint 后立刻卸载并关库，模拟并发超时后 afterEach 清理现场。
    const command = harness.command({
      op: 'undoCheckpoint',
      id: checkpoint.id,
      expectedCurrentTree: preview.expectedCurrentTree,
    });
    await harness.dispose();
    store.close();
    await expect(command).resolves.toBeUndefined();
  }, 30_000);

  it('未先卸载就关库时 emitState 落入关库错误：静默返回不抛未处理拒绝', async () => {
    const { scratch, repoPath } = makeRepo();
    const { store, worktrees } = makeStore();
    const harness = await makeHarness(join(scratch, 'data'), worktrees);
    await harness.command({
      op: 'create',
      taskId: 'wt-close-before-dispose',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    store.close();
    await expect(harness.command({ op: 'state' })).resolves.toBeUndefined();
    await harness.dispose();
  });
});

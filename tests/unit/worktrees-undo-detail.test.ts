import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { removeTempDirSync } from './helpers/remove-temp-dir';
import {
  AUDIT_ENTRY_EVENT,
  WORKTREES_STATE_EVENT,
  type WorktreeUndoDetail,
} from '../../packages/contracts/src/index';
import { createWorktreeStore, openStore, type Store } from '../../packages/store/src/index';

// 覆盖：plugins/worktrees/server 的 undoDetail 命令：按编号取撤回记录存好的前后全文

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

function makeRepo(): string {
  const scratch = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}undo-detail-repo-`),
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
  return repoPath;
}

function makeStore() {
  const scratch = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}undo-detail-db-`),
  );
  temporaryDirs.push(scratch);
  const store = openStore(join(scratch, 'settings.db'), migrationsDir);
  openedStores.push(store);
  return { store, worktrees: createWorktreeStore(store) };
}

interface DetailState {
  readonly op: string;
  readonly errors: readonly string[];
  readonly undoDetail?: WorktreeUndoDetail;
}

interface Harness {
  command(payload: Record<string, unknown>): Promise<void>;
  details(): readonly DetailState[];
  audits(): readonly Record<string, unknown>[];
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
    details: () =>
      events
        .filter((item) => item.event === WORKTREES_STATE_EVENT)
        .map((item) => item.payload['state'] as DetailState)
        .filter((state) => state.op === 'undoDetail'),
    audits: () =>
      events
        .filter((item) => item.event === AUDIT_ENTRY_EVENT)
        .map((item) => (item.payload['payload'] ?? {}) as Record<string, unknown>),
    dispose: async () => {
      for (const dispose of localDisposers.splice(0)) await dispose();
    },
  };
  disposers.push(() => harness.dispose());
  return harness;
}

async function setup() {
  const repoPath = makeRepo();
  const { worktrees } = makeStore();
  const harness = await makeHarness(join(dirname(repoPath), 'data'), worktrees);
  await harness.command({
    op: 'create',
    taskId: 'wt-undo-detail',
    memberId: '测试',
    repoPath,
    allowedPaths: ['src/**'],
  });
  const row = worktrees.getByTask('wt-undo-detail');
  if (row === null) throw new Error('测试副本没建起来');
  return { harness, worktrees, row };
}

function insertEntry(
  worktrees: ReturnType<typeof createWorktreeStore>,
  row: { id: string; taskId: string; worktreePath: string },
  opts: {
    id: string;
    beforeText: string | null;
    afterText: string;
    state?: 'available' | 'undone' | 'stale';
    deadline?: number;
    external?: boolean;
  },
) {
  const before =
    opts.external === true
      ? JSON.stringify({ label: '越界写', tool: 'external', relativePath: 'x', paths: [] })
      : opts.beforeText;
  worktrees.insertUndo({
    id: opts.id,
    worktreeId: row.id,
    taskId: row.taskId,
    memberId: '测试',
    path: join(row.worktreePath, 'src', 'a.ts'),
    relativePath: opts.external === true ? undo.NON_UNDOABLE_RECORD_MARKER : 'src/a.ts',
    kind: 'overwrite',
    risk: 'danger',
    state: opts.state ?? 'available',
    reason: '',
    beforeText: before,
    afterText: opts.afterText,
    beforeHash: before === null ? null : undo.sha256(before),
    afterHash: undo.sha256(opts.afterText),
    createdAt: Date.now() - 1000,
    deadline: opts.deadline ?? Date.now() + 86_400_000,
    undoneAt: null,
  });
}

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  for (const store of openedStores.splice(0)) store.close();
  for (const dir of temporaryDirs.splice(0)) removeTempDirSync(dir);
});

describe('worktrees undoDetail 命令', () => {
  it('可撤的记录回存好的前后全文，超过 120 字也整段拿到', async () => {
    const { harness, worktrees, row } = await setup();
    const beforeText = '改之前的内容。'.repeat(40);
    const afterText = '改之后的内容。'.repeat(50);
    expect(beforeText.length).toBeGreaterThan(120);
    expect(afterText.length).toBeGreaterThan(120);
    insertEntry(worktrees, row, { id: 'detail-full', beforeText, afterText });

    await harness.command({ op: 'undoDetail', id: 'detail-full' });

    const results = harness.details();
    expect(results.length).toBe(1);
    expect(results[0]!.errors).toEqual([]);
    const detail = results[0]!.undoDetail;
    if (detail === undefined) throw new Error('undoDetail 没带回全文');
    expect(detail.id).toBe('detail-full');
    expect(detail.beforeText).toBe(beforeText);
    expect(detail.afterText).toBe(afterText);
    // 全文不是列表里那 120 字预览
    expect(detail.beforeText?.length).toBe(beforeText.length);
    expect(detail.afterText.length).toBe(afterText.length);
  });

  it('beforeText 为 null 时回 null，表示改之前没有这个文件', async () => {
    const { harness, worktrees, row } = await setup();
    insertEntry(worktrees, row, {
      id: 'detail-create',
      beforeText: null,
      afterText: '新建的文件内容' + '行'.repeat(200),
    });

    await harness.command({ op: 'undoDetail', id: 'detail-create' });

    const results = harness.details();
    expect(results.length).toBe(1);
    expect(results[0]!.errors).toEqual([]);
    expect(results[0]!.undoDetail!.beforeText).toBeNull();
    expect(results[0]!.undoDetail!.afterText.length).toBeGreaterThan(120);
  });

  it('审计记 worktree_undo_detail', async () => {
    const { harness, worktrees, row } = await setup();
    insertEntry(worktrees, row, {
      id: 'detail-audit',
      beforeText: '旧' + '甲'.repeat(150),
      afterText: '新' + '乙'.repeat(150),
    });

    await harness.command({ op: 'undoDetail', id: 'detail-audit' });

    const audit = harness.audits().find((entry) => entry['action'] === 'worktree_undo_detail');
    expect(audit).toBeDefined();
    expect(audit?.['entryId']).toBe('detail-audit');
  });

  it('已经撤回过的记录回人话，不给全文', async () => {
    const { harness, worktrees, row } = await setup();
    insertEntry(worktrees, row, {
      id: 'detail-undone',
      beforeText: '旧',
      afterText: '新',
      state: 'undone',
    });

    await harness.command({ op: 'undoDetail', id: 'detail-undone' });

    const results = harness.details();
    expect(results.length).toBe(1);
    expect(results[0]!.errors).toContain('这条已经撤回过了');
    expect(results[0]!.undoDetail).toBeUndefined();
  });

  it('过了截止时间的记录回人话，不给全文', async () => {
    const { harness, worktrees, row } = await setup();
    insertEntry(worktrees, row, {
      id: 'detail-expired',
      beforeText: '旧',
      afterText: '新',
      deadline: Date.now() - 1000,
    });

    await harness.command({ op: 'undoDetail', id: 'detail-expired' });

    const results = harness.details();
    expect(results.length).toBe(1);
    expect(results[0]!.errors).toContain('过了 24 小时，这处改动不能再撤，也不再给看全文');
    expect(results[0]!.undoDetail).toBeUndefined();
  });

  it('external 记录回人话，不给全文', async () => {
    const { harness, worktrees, row } = await setup();
    insertEntry(worktrees, row, {
      id: 'detail-external',
      beforeText: '旧',
      afterText: '新',
      external: true,
    });

    await harness.command({ op: 'undoDetail', id: 'detail-external' });

    const results = harness.details();
    expect(results.length).toBe(1);
    expect(results[0]!.errors).toContain('这条没有可看的改动前后全文');
    expect(results[0]!.undoDetail).toBeUndefined();
  });

  it('编号不存在回人话', async () => {
    const { harness } = await setup();

    await harness.command({ op: 'undoDetail', id: 'detail-not-exist' });

    const results = harness.details();
    expect(results.length).toBe(1);
    expect(results[0]!.errors).toContain('找不到这条改动记录');
    expect(results[0]!.undoDetail).toBeUndefined();
  });
});

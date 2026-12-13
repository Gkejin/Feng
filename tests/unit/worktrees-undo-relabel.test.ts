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
} from '../../packages/contracts/src/index';
import { createWorktreeStore, openStore, type Store } from '../../packages/store/src/index';

const { configureGitDeps } = await import('../../plugins/worktrees/git.mjs');
const { configurePathDeps } = await import('../../plugins/worktrees/paths.mjs');
const { configureStateDeps } = await import('../../plugins/worktrees/state.mjs');
const { default: applyWorktreesPlugin } = await import('../../plugins/worktrees/server/index.mjs');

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
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}wtu-relabel-repo-`),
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
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}wtu-relabel-db-`),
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

async function setupWorktree(taskId: string) {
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
  const row = worktrees.getByTask(taskId);
  expect(row).not.toBeNull();
  return { harness, worktrees, row: row! };
}

/** 模拟「文件已写回、记录没标上」：让 updateUndo 连续三次抛错。 */
function breakUpdateUndo(worktrees: ReturnType<typeof createWorktreeStore>) {
  return vi.spyOn(worktrees, 'updateUndo').mockImplementation(() => {
    throw new Error('数据库写不进去');
  });
}

describe('撤回记录补标', () => {
  it('写回文件后记录没标上，再撤回只补标记录，不报文件被改过', async () => {
    const { harness, worktrees, row } = await setupWorktree('wtu-relabel-overwrite');
    const target = join(row.worktreePath, 'src', 'app.ts');
    const original = readFileSync(target, 'utf8');

    await harness.command({
      op: 'write',
      taskId: 'wtu-relabel-overwrite',
      path: target,
      text: '成员写的版本\n',
    });
    const entry = worktrees.listUndo().find((item) => item.relativePath === 'src/app.ts')!;
    expect(entry.kind).toBe('overwrite');
    expect(entry.beforeText).toBe(original);

    const updateUndo = breakUpdateUndo(worktrees);

    const first = harness.command({ op: 'undoWrite', id: entry.id });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(1));
    harness.decide(harness.approvalCards().at(-1)!.approvalId, true);
    await first;

    expect(harness.states('undoWrite').at(-1)?.notice).toContain('记录没改过来');
    expect(readFileSync(target, 'utf8')).toBe(original);
    expect(worktrees.getUndo(entry.id)?.state).toBe('available');

    updateUndo.mockRestore();

    await harness.command({ op: 'undoWrite', id: entry.id });
    const last = harness.states('undoWrite').at(-1)!;
    expect(last.errors.join('\n')).not.toContain('文件后来又被改过');
    expect(last.errors.join('\n')).toBe('');
    expect(last.notice).toContain('这条早就撤回了，记录补标好了');
    expect(worktrees.getUndo(entry.id)?.state).toBe('undone');
    expect(readFileSync(target, 'utf8')).toBe(original);
  });

  it('新建文件撤回后记录没标上，再撤回认文件已不在，只补标记录', async () => {
    const { harness, worktrees, row } = await setupWorktree('wtu-relabel-create');
    const target = join(row.worktreePath, 'src', 'created.ts');

    await harness.command({
      op: 'write',
      taskId: 'wtu-relabel-create',
      path: target,
      text: '新建的一版\n',
    });
    const entry = worktrees.listUndo().find((item) => item.relativePath === 'src/created.ts')!;
    expect(entry.kind).toBe('create');
    expect(existsSync(target)).toBe(true);

    const updateUndo = breakUpdateUndo(worktrees);

    const first = harness.command({ op: 'undoWrite', id: entry.id });
    await vi.waitFor(() => expect(harness.approvalCards()).toHaveLength(1));
    harness.decide(harness.approvalCards().at(-1)!.approvalId, true);
    await first;

    expect(harness.states('undoWrite').at(-1)?.notice).toContain('记录没改过来');
    expect(existsSync(target)).toBe(false);
    expect(worktrees.getUndo(entry.id)?.state).toBe('available');

    updateUndo.mockRestore();

    await harness.command({ op: 'undoWrite', id: entry.id });
    const last = harness.states('undoWrite').at(-1)!;
    expect(last.errors.join('\n')).not.toContain('文件已经不在了');
    expect(last.errors.join('\n')).not.toContain('文件后来又被改过');
    expect(last.notice).toContain('这条早就撤回了，记录补标好了');
    expect(worktrees.getUndo(entry.id)?.state).toBe('undone');
    expect(existsSync(target)).toBe(false);
  });
});

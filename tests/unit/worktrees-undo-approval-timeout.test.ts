import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { removeTempDirSync } from './helpers/remove-temp-dir';
import { APPROVAL_COMMAND_EVENT, WORKTREES_STATE_EVENT } from '../../packages/contracts/src/index';
import { createWorktreeStore, openStore, type Store } from '../../packages/store/src/index';

// 覆盖：plugins/worktrees 撤回等审批超时与审批插件卸载结算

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
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}undo-timeout-`),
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
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}undo-timeout-db-`),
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

async function makeHarness(
  dataDir: string,
  worktrees: ReturnType<typeof createWorktreeStore>,
  timeoutMs: number,
) {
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
    timer: {
      setTimeout: (callback: () => void, ms: number) => {
        const id = setTimeout(callback, ms);
        return { dispose: () => clearTimeout(id) };
      },
    },
    undoApprovalTimeoutMs: timeoutMs,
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
  return {
    command: (payload: Record<string, unknown>) =>
      Promise.all(
        [...(listeners.get('worktrees/command') ?? [])].map((handler) =>
          Promise.resolve(handler(payload)),
        ),
      ).then(() => undefined),
    states: (op: string) =>
      events
        .filter((item) => item.event === WORKTREES_STATE_EVENT)
        .map((item) => item.payload['state'] as StateProbe)
        .filter((state) => state.op === op),
    approvalCards: () =>
      events
        .filter((item) => item.event === APPROVAL_COMMAND_EVENT)
        .map((item) => item.payload as { op?: string; approvalId?: string })
        .filter((item) => item.op === 'enqueue'),
    emitPluginUnloaded: (pluginId: string) =>
      emit('plugin/unloaded', { type: 'plugin/unloaded', pluginId, reason: '测试卸载' }),
    dispose: async () => {
      for (const dispose of localDisposers.splice(0)) await dispose();
    },
  };
}

async function setup(timeoutMs: number) {
  const { scratch, repoPath } = makeRepo();
  const { worktrees } = makeStore();
  const harness = await makeHarness(join(scratch, 'data'), worktrees, timeoutMs);
  await harness.command({
    op: 'create',
    taskId: 'wtu-approval-timeout',
    memberId: '测试',
    repoPath,
    allowedPaths: ['src/**'],
  });
  const row = worktrees.getByTask('wtu-approval-timeout');
  if (row === null) throw new Error('测试副本没建起来');
  const filePath = join(row.worktreePath, 'src', 'a.ts');
  writeFileSync(filePath, '新内容');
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
  disposers.push(() => harness.dispose());
  return { harness, worktrees, row, entryId };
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

describe('撤回等审批不会永远转圈', () => {
  it('超时按不批结束并提醒，没动文件', async () => {
    const { harness, worktrees, entryId } = await setup(40);
    const command = harness.command({ op: 'undoWrite', id: entryId });
    await vi.waitFor(() => expect(harness.approvalCards().length).toBe(1));
    await vi.waitFor(
      () => expect(harness.states('undoWrite').at(-1)?.notice).toContain('撤回等审批超时，没执行'),
      { timeout: 3000 },
    );
    await command;
    expect(worktrees.getUndo(entryId)?.state).toBe('available');
  }, 15_000);

  it('审批插件卸载时在等的撤回立即结束并提醒，别的插件卸载不结算', async () => {
    const { harness, entryId } = await setup(60_000);
    const command = harness.command({ op: 'undoWrite', id: entryId });
    await vi.waitFor(() => expect(harness.approvalCards().length).toBe(1));
    harness.emitPluginUnloaded('dispatch');
    expect(harness.states('undoWrite').at(-1)?.notice).toBeUndefined();
    harness.emitPluginUnloaded('approvals');
    await command;
    expect(harness.states('undoWrite').at(-1)?.notice).toContain('审批插件已卸载，撤回没执行');
  }, 15_000);
});

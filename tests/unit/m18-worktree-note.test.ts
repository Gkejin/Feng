import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { removeTempDirSync } from './helpers/remove-temp-dir';
import {
  WORKTREES_COMMAND_EVENT,
  WORKTREES_STATE_EVENT,
  type WorktreeRecord,
} from '../../packages/contracts/src/index';
import { createWorktreeStore, openStore, type Store } from '../../packages/store/src/index';

const root = fileURLToPath(new URL('../../', import.meta.url));
const migrationsDir = join(root, 'packages/store/migrations');
const temporaryDirs: string[] = [];
const openedStores: Store[] = [];

const { configureGitDeps } = await import('../../plugins/worktrees/git.mjs');
const { configurePathDeps } = await import('../../plugins/worktrees/paths.mjs');
const { configureStateDeps } = await import('../../plugins/worktrees/state.mjs');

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
  linkDirectory: () => Promise.resolve(),
};
configureGitDeps({ exec: controlledExec, fs: controlledFs });
configurePathDeps({ exec: controlledExec, fs: controlledFs });
configureStateDeps({ exists: controlledFs.exists });

function makeStore() {
  const scratch = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}m18-note-`),
  );
  temporaryDirs.push(scratch);
  const store = openStore(join(scratch, 'settings.db'), migrationsDir);
  openedStores.push(store);
  return { store, worktrees: createWorktreeStore(store) };
}

function record(overrides: Partial<WorktreeRecord> = {}): WorktreeRecord {
  return {
    id: 'wt-note-1',
    taskId: 'm18-note-task',
    memberId: 'coder',
    repoPath: '/repo',
    worktreePath: '/copy',
    branch: 'pa/m18-note-task',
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

async function makePluginHarness(worktrees: ReturnType<typeof createWorktreeStore>) {
  const listeners = new Map<string, ((payload: unknown) => void | Promise<void>)[]>();
  const events: { event: string; payload: Record<string, unknown> }[] = [];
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
    dataDir: join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}m18-note-data`),
    exec: controlledExec,
    file: {
      open: () =>
        Promise.resolve({
          write: () => Promise.resolve(),
          dispose: () => undefined,
        }),
    },
  };
  const { default: applyWorktreesPlugin } =
    await import('../../plugins/worktrees/server/index.mjs');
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
              rows: readonly (WorktreeRecord & { note: string })[];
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

describe('M18 工作副本备注', () => {
  it('写备注后列表里能读到（存储层）', () => {
    const { worktrees } = makeStore();
    worktrees.insert(record());
    expect(worktrees.list()[0]?.note).toBe('');

    worktrees.setNote('wt-note-1', '等待评审');
    const row = worktrees.list()[0];
    expect(row?.note).toBe('等待评审');
    expect(worktrees.getById('wt-note-1')?.note).toBe('等待评审');
  });

  it('超长备注被截到 200 字（存储层）', () => {
    const { worktrees } = makeStore();
    worktrees.insert(record());
    const long = '备'.repeat(250);
    worktrees.setNote('wt-note-1', long);
    expect(worktrees.list()[0]?.note).toBe('备'.repeat(200));
    expect(worktrees.list()[0]?.note).toHaveLength(200);
  });

  it('setNote 命令写备注，emitState 的列表带上备注', async () => {
    const { worktrees } = makeStore();
    worktrees.insert(record());
    const harness = await makePluginHarness(worktrees);

    await harness.command({ op: 'setNote', id: 'wt-note-1', note: '今晚联调' });
    const last = harness.stateEvents().at(-1);
    expect(last?.op).toBe('setNote');
    expect(last?.errors).toEqual([]);
    expect(last?.rows[0]?.note).toBe('今晚联调');
    expect(worktrees.getById('wt-note-1')?.note).toBe('今晚联调');
  });

  it('setNote 命令找不到工作副本时报错', async () => {
    const { worktrees } = makeStore();
    const harness = await makePluginHarness(worktrees);
    await harness.command({ op: 'setNote', id: 'not-exist', note: 'x' });
    const last = harness.stateEvents().at(-1);
    expect(last?.op).toBe('setNote');
    expect(last?.errors).toEqual(['找不到这个工作副本']);
  });
});

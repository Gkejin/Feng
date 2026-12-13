import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorktreeStore, openStore, type Store } from '../../packages/store/src/index';
import { removeTempDirSync } from './helpers/remove-temp-dir';

const { configureGitDeps } = await import('../../plugins/worktrees/git.mjs');
const { configurePathDeps } = await import('../../plugins/worktrees/paths.mjs');
const { default: applyWorktreesPlugin } = await import('../../plugins/worktrees/server/index.mjs');
const { toUndoItem } = await import('../../plugins/worktrees/undo.mjs');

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
    const { promisify } = await import('node:util');
    const { execFile } = await import('node:child_process');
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

function scratch(prefix: string): string {
  const dir = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}${prefix}-`),
  );
  temporaryDirs.push(dir);
  return dir;
}

function makeRepo() {
  const dir = scratch('wtuc-repo-');
  const repoPath = join(dir, 'repo');
  mkdirSync(join(repoPath, 'src'), { recursive: true });
  execFileSync('git', ['init', '-q', repoPath]);
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoPath });
  writeFileSync(join(repoPath, 'src', 'app.ts'), 'export const ok = true;\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: repoPath });
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'],
    { cwd: repoPath },
  );
  return { dir, repoPath };
}

function makeStore(dir: string, migrations = migrationsDir) {
  const store = openStore(join(dir, 'settings.db'), migrations);
  openedStores.push(store);
  return { store, worktrees: createWorktreeStore(store) };
}

function makeHarness(
  worktrees: ReturnType<typeof createWorktreeStore>,
  tasks: readonly Record<string, unknown>[],
) {
  const listeners = new Map<string, ((payload: unknown) => void | Promise<void>)[]>();
  const ctx: Record<string, unknown> = {
    'worktrees:store': worktrees,
    'task-board:center': { view: () => ({ tasks }) },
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
  ctx['emit'] = () => undefined;
  ctx['effect'] = (run: () => void | Promise<void>) => run();
  const resources = {
    dataDir: join(scratch('wtuc-data-'), 'data'),
    exec: controlledExec,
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
  const applied = applyWorktreesPlugin(ctx, resources);
  disposers.push(async () => {
    await applied;
  });
  return {
    command: async (payload: Record<string, unknown>) => {
      await applied;
      for (const handler of [...(listeners.get('worktrees/command') ?? [])]) await handler(payload);
    },
  };
}

afterEach(() => {
  for (const dispose of disposers.splice(0)) void Promise.resolve(dispose()).catch(() => undefined);
  for (const store of openedStores.splice(0)) store.close();
  for (const dir of temporaryDirs.splice(0)) removeTempDirSync(dir);
  configureGitDeps({ exec: controlledExec, fs: controlledFs });
  configurePathDeps({ exec: controlledExec, fs: controlledFs });
});

describe('改动记录带对话号', () => {
  it('派活任务的对话号随写入落库、读回一致，并带到界面条目', async () => {
    const { repoPath } = makeRepo();
    const { worktrees } = makeStore(scratch('wtuc-db-'));
    const harness = makeHarness(worktrees, [
      { id: 'wtuc-task', sourceConversationId: 'g-这段对话' },
    ]);
    await harness.command({
      op: 'create',
      taskId: 'wtuc-task',
      memberId: '陈默',
      repoPath,
      allowedPaths: ['src/**'],
    });
    const row = worktrees.getByTask('wtuc-task')!;
    await harness.command({
      op: 'write',
      taskId: 'wtuc-task',
      path: join(row.worktreePath, 'src', 'created.ts'),
      text: '这段对话写的\n',
    });

    const entry = worktrees.listUndo().find((item) => item.relativePath === 'src/created.ts');
    expect(entry).toBeDefined();
    expect(entry!.conversationId).toBe('g-这段对话');
    expect(worktrees.getUndo(entry!.id)!.conversationId).toBe('g-这段对话');
    expect(toUndoItem(entry!)['conversationId']).toBe('g-这段对话');
  });

  it('旧库没有 conversation_id 列时，旧记录读出空串', () => {
    const dir = scratch('wtuc-old-');
    const oldMigrations = join(dir, 'migrations');
    mkdirSync(oldMigrations);
    for (const name of readdirSync(migrationsDir).filter((name) =>
      /^0(0[1-9]|1[0-9])-/.test(name),
    )) {
      copyFileSync(join(migrationsDir, name), join(oldMigrations, name));
    }
    const { store, worktrees } = makeStore(scratch('wtuc-olddb-'), oldMigrations);
    expect(
      store.db.prepare("SELECT name FROM pragma_table_info('worktree_undo_entries')").all(),
    ).not.toContainEqual({ name: 'conversation_id' });
    store.db
      .prepare(
        `INSERT INTO worktree_undo_entries (
      id, worktree_id, task_id, member_id, path, relative_path, kind, risk, state, reason,
      before_text, after_text, before_hash, after_hash, created_at, deadline, undone_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'wtu-old',
        'wt-1',
        'wtuc-task',
        '陈默',
        '/tmp/a.ts',
        'src/a.ts',
        'create',
        'danger',
        'available',
        '',
        null,
        '新\n',
        null,
        'hash',
        1000,
        2000,
        null,
      );

    const entry = worktrees.getUndo('wtu-old');
    expect(entry).not.toBeNull();
    expect(entry!.conversationId).toBe('');
    expect(toUndoItem(entry!)['conversationId']).toBe('');
  });
});

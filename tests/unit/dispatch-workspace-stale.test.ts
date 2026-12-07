/* global setTimeout */
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { wireCenterDispatcher } from '../../plugins/dispatch/center-wiring.mjs';

interface Row {
  taskId: string;
  repoPath: string;
  worktreePath: string;
  baseRef: string;
}

interface PreparedTask {
  id: string;
  readOnly: boolean;
  repoPath: string;
  writeScope: string[];
  workspace: { path: string; baseCommit: string; targetBranch: string } | null;
  claim: { memberId: string; sessionId: string; worktreePath: string };
}

interface Prepared {
  ok: boolean;
  error?: string;
  built?: boolean;
  existing?: boolean;
  path?: string;
  cwd?: string;
  worktreePath?: string;
  baseCommit?: string;
  targetBranch?: string;
}

type DispatcherWithPrep = ReturnType<typeof wireCenterDispatcher> & {
  prepareWorkspace: (taskId: string, memberId?: string) => Promise<Prepared>;
};

const tempDirs: string[] = [];
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tempBase(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dispatch-stale-'));
  tempDirs.push(dir);
  return dir;
}

/** 一件填好仓库和写范围的改码件：workspace.path 记着上一任留下的位置。 */
function taskWith(path: string): PreparedTask {
  return {
    id: 't1',
    readOnly: false,
    repoPath: 'D:/仓库',
    writeScope: ['src'],
    workspace: { path, baseCommit: 'base-old', targetBranch: 'main' },
    claim: { memberId: 'feng', sessionId: 's-1', worktreePath: path },
  };
}

/**
 * 假任务中心和假 worktrees 商店：create 时照工作副本插件的样子按任务号换上登记行，
 * git 只回分支和起点提交，timer 只等一下，别真等半分钟。
 */
function harness(task: PreparedTask, rows: Row[], createdPath: string, withFs = true) {
  const emits: { op: string; payload: Record<string, unknown> }[] = [];
  const center = {
    view: () => ({ tasks: [task] }),
    attachWorktree: (_actor: unknown, input: Record<string, string>) => {
      task.workspace = {
        path: String(input['worktreePath']),
        baseCommit: String(input['baseCommit']),
        targetBranch: String(input['targetBranch']),
      };
      task.claim.worktreePath = String(input['worktreePath']);
      return { ok: true };
    },
  };
  const dispatcher = wireCenterDispatcher({
    ctx: {
      'worktrees:store': {
        getByTask: (key: string) => rows.find((row) => row.taskId === key) ?? null,
        list: () => rows,
      },
      // 假的 ctx.fs：目录在不在按真磁盘判（测试里可以用 node:fs，插件源码不许）。
      ...(withFs
        ? { fs: () => ({ exists: (path: string) => Promise.resolve(existsSync(path)) }) }
        : {}),
      on: () => () => undefined,
      reflect: { get: (name: string) => (name === 'task-board:center' ? center : undefined) },
    },
    resources: {
      exec: {
        run: (_cmd: string, args: string[]) =>
          Promise.resolve({
            code: 0,
            stdout: args.includes('--abbrev-ref') ? 'main\n' : '',
            stderr: '',
          }),
      },
      timer: { setTimeout: (fn: () => void) => setTimeout(fn, 1) },
    },
    plan: () => null,
    freeSlots: () => 0,
    limitOf: () => 0,
    labelOf: (id: string) => id,
    duty: () => ({}),
    resting: () => false,
    paused: () => false,
    emitAcp: () => undefined,
    emitWorktree: (op: string, payload: Record<string, unknown>) => {
      emits.push({ op, payload });
      if (op !== 'create') return;
      const taskId = String(payload['taskId']);
      const row = rows.find((item) => item.taskId === taskId);
      if (row === undefined) {
        rows.push({
          taskId,
          repoPath: String(payload['repoPath']),
          worktreePath: createdPath,
          baseRef: 'base-1',
        });
      } else {
        row.repoPath = String(payload['repoPath']);
        row.worktreePath = createdPath;
        row.baseRef = 'base-1';
      }
    },
    promptCheckpoint: () => undefined,
    startAndPrompt: () => undefined,
    dispatchRulesService: () => null,
    runningCountsByMember: () => ({}),
    log: () => undefined,
  }) as DispatcherWithPrep;
  return { dispatcher, emits, center };
}

describe('prepareWorkspace 碰上过期工作副本', () => {
  it('任务上记着的副本不在登记里：新建副本、把新路径挂回任务', async () => {
    const base = await tempBase();
    const stale = join(base, 'gone');
    const created = join(base, 'center-t1');
    const task = taskWith(stale);
    const env = harness(task, [], created);
    const result = await env.dispatcher.prepareWorkspace('t1');

    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(result.existing).toBe(false);
    expect(env.emits.map((item) => item.op)).toEqual(['create']);
    expect(env.emits[0]?.payload['taskId']).toBe('center-t1');
    expect(result.worktreePath).toBe(created);
    expect(result.worktreePath).not.toBe(stale);
    expect(result.cwd).toBe(created);
    expect(task.workspace?.path).toBe(created);
    expect(task.workspace?.baseCommit).toBe('base-1');
    expect(task.claim.worktreePath).toBe(created);
  });

  it('登记还在但目录已删：照样新建副本、换掉任务上的旧路径', async () => {
    const base = await tempBase();
    const stale = join(base, 'gone');
    const created = join(base, 'center-t1');
    const task = taskWith(stale);
    // 登记行还挂着，目录已经被清理掉。
    const env = harness(
      task,
      [{ taskId: 'center-t1', repoPath: 'D:/仓库', worktreePath: stale, baseRef: 'base-old' }],
      created,
    );
    const result = await env.dispatcher.prepareWorkspace('t1');

    expect(result.ok).toBe(true);
    expect(result.existing).toBe(false);
    expect(env.emits.map((item) => item.op)).toEqual(['create']);
    expect(result.worktreePath).toBe(created);
    expect(result.worktreePath).not.toBe(stale);
    expect(task.workspace?.path).toBe(created);
    expect(task.workspace?.baseCommit).toBe('base-1');
    expect(task.claim.worktreePath).toBe(created);
  });

  it('判不了目录在不在（没给 ctx.fs）：按不在处理，照常新建副本', async () => {
    const base = await tempBase();
    const stale = join(base, 'gone');
    const created = join(base, 'center-t1');
    const task = taskWith(stale);
    // 登记行还在，但拿不到判目录的口子：不能因为判不了就把新会话送进可能不存在的目录。
    const env = harness(
      task,
      [{ taskId: 'center-t1', repoPath: 'D:/仓库', worktreePath: stale, baseRef: 'base-old' }],
      created,
      false,
    );
    const result = await env.dispatcher.prepareWorkspace('t1');

    expect(result.ok).toBe(true);
    expect(result.existing).toBe(false);
    expect(env.emits.map((item) => item.op)).toEqual(['create']);
    expect(result.worktreePath).toBe(created);
    expect(result.worktreePath).not.toBe(stale);
    expect(task.workspace?.path).toBe(created);
    expect(task.claim.worktreePath).toBe(created);
  });

  it('登记和目录都在：照旧复用，不重复建', async () => {
    const base = await tempBase();
    const task = taskWith(base);
    const env = harness(
      task,
      [{ taskId: 'center-t1', repoPath: 'D:/仓库', worktreePath: base, baseRef: 'base-1' }],
      join(base, 'center-t1'),
    );
    const result = await env.dispatcher.prepareWorkspace('t1');

    expect(result.ok).toBe(true);
    expect(result.existing).toBe(true);
    expect(result.worktreePath).toBe(base);
    expect(result.baseCommit).toBe('base-old');
    expect(result.targetBranch).toBe('main');
    expect(env.emits).toEqual([]);
    expect(task.workspace?.path).toBe(base);
    expect(task.claim.worktreePath).toBe(base);
  });
});

/* global setTimeout */
import { existsSync, mkdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
import { wireCenterDispatcher } from '../../plugins/dispatch/center-wiring.mjs';

const SCHEDULER = { role: 'scheduler', memberId: 'main-brain' } as const;
const DISPATCHER = { role: 'dispatcher' } as const;
const NOW = 1_000;
let tempRoot = '';
let WORKTREE = '';

beforeEach(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 'center-prepare-workspace-'));
  WORKTREE = join(tempRoot, 'center-t1');
});
afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

interface Prepared {
  ok: boolean;
  error?: string;
  built?: boolean;
  path?: string;
  worktreePath?: string;
  baseCommit?: string;
  targetBranch?: string;
  existing?: boolean;
  cwd?: string;
}
type DispatcherWithPrep = ReturnType<typeof wireCenterDispatcher> & {
  prepareWorkspace: (taskId: string, memberId?: string) => Promise<Prepared>;
};
interface Row {
  taskId: string;
  repoPath: string;
  worktreePath: string;
  baseRef: string;
}

/**
 * 一套够跑「建分支副本」的派活：create 时把登记行写进假 worktrees 商店，git 只回分支和起点提交。
 * center 可用真服务（默认）或注入的替身；timer 只等一下，别真等半分钟。
 */
function harness(center: unknown = null) {
  const service = center ?? createCenterService({ now: () => NOW });
  const rows: Row[] = [];
  const emits: string[] = [];
  const dispatcher = wireCenterDispatcher({
    ctx: {
      'worktrees:store': {
        getByTask: (key: string) => rows.find((row) => row.taskId === key) ?? null,
        list: () => rows,
      },
      // 假的 ctx.fs：目录在不在按真磁盘判（测试里可以用 node:fs，插件源码不许）。
      fs: () => ({ exists: (path: string) => Promise.resolve(existsSync(path)) }),
      on: () => () => undefined,
      reflect: { get: (name: string) => (name === 'task-board:center' ? service : undefined) },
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
      emits.push(op);
      if (op !== 'create' || rows.some((row) => row.taskId === payload['taskId'])) return;
      // 照工作副本插件 create 的副作用真建出目录，复用判断才看得见副本还在。
      mkdirSync(WORKTREE, { recursive: true });
      rows.push({
        taskId: String(payload['taskId']),
        repoPath: String(payload['repoPath']),
        worktreePath: WORKTREE,
        baseRef: 'base-1',
      });
    },
    promptCheckpoint: () => undefined,
    startAndPrompt: () => undefined,
    dispatchRulesService: () => null,
    runningCountsByMember: () => ({}),
    log: () => undefined,
  }) as DispatcherWithPrep;
  return { center: service, dispatcher, emits };
}

/** 发一件并领下来：写范围、仓库都填上。 */
function publishAndClaim(
  service: ReturnType<typeof createCenterService>,
  fields: Record<string, unknown> = {},
) {
  const published = service.publish(SCHEDULER, {
    title: '改甲',
    goal: '甲能用',
    repoPath: 'D:/仓库',
    writeScope: ['src'],
    steps: ['改 src/a.ts'],
    verify: '跑单测',
    ...fields,
  });
  const taskId = published.task?.id ?? '';
  service.claim(DISPATCHER, { taskId, memberId: 'feng', sessionId: 's-1' });
  return taskId;
}

describe('prepareWorkspace 管道操作', () => {
  it('改码件建 pa/center-tN 分支副本并登记两处路径', async () => {
    const env = harness();
    const taskId = publishAndClaim(env.center as ReturnType<typeof createCenterService>);
    const result = await env.dispatcher.prepareWorkspace(taskId);

    expect(result.error).toBeUndefined();
    expect(result.built).toBe(true);
    expect(result.worktreePath).toBe(WORKTREE);
    expect(result.baseCommit).toBe('base-1');
    expect(result.targetBranch).toBe('main');
    // 走的是工作副本插件的 create，任务号带 center- 前缀 → pa/center-tN 分支。
    expect(env.emits).toEqual(['create']);

    const service = env.center as ReturnType<typeof createCenterService>;
    const task = service.view().tasks.find((item) => item.id === taskId);
    expect(task?.workspace?.path).toBe(WORKTREE);
    expect(task?.claim?.worktreePath).toBe(WORKTREE);
  });

  it('再调返回同一路径，不重复建副本', async () => {
    const env = harness();
    const taskId = publishAndClaim(env.center as ReturnType<typeof createCenterService>);
    const first = await env.dispatcher.prepareWorkspace(taskId);
    const second = await env.dispatcher.prepareWorkspace(taskId);

    expect(first.worktreePath).toBe(WORKTREE);
    expect(second.worktreePath).toBe(WORKTREE);
    expect(second.existing).toBe(true);
    expect(env.emits.filter((op) => op === 'create')).toHaveLength(1);
  });

  it('只读件不建副本', async () => {
    const env = harness();
    const taskId = publishAndClaim(env.center as ReturnType<typeof createCenterService>, {
      readOnly: true,
      repoPath: '',
      writeScope: [],
    });
    const result = await env.dispatcher.prepareWorkspace(taskId);

    expect(result.error).toBeUndefined();
    expect(result.built).toBe(false);
    expect(env.emits).toEqual([]);
    const service = env.center as ReturnType<typeof createCenterService>;
    expect(service.view().tasks.find((item) => item.id === taskId)?.workspace?.path ?? '').toBe('');
  });

  it('没写范围的件不建副本', async () => {
    // 发布校验拦「改码没写范围」，用替身中心给一件没写范围的改码件照状态机口径测。
    const taskId = 't-no-scope';
    const fakeCenter = {
      view: () => ({
        tasks: [
          {
            id: taskId,
            readOnly: false,
            repoPath: 'D:/仓库',
            writeScope: [],
            workspace: null,
            claim: { memberId: 'feng', sessionId: 's-1', worktreePath: '' },
          },
        ],
      }),
      attachWorktree: () => ({ ok: true }),
    };
    const env = harness(fakeCenter);
    const result = await env.dispatcher.prepareWorkspace(taskId);

    expect(result.error).toBeUndefined();
    expect(result.built).toBe(false);
    expect(env.emits).toEqual([]);
  });
});

/* global setTimeout */
import { describe, expect, it } from 'vitest';
import { createCenterService } from '../task-board/center-service.mjs';
import { wireCenterDispatcher } from './center-wiring.mjs';

const DISPATCHER = { role: 'dispatcher' };
const SCHEDULER = { role: 'scheduler', memberId: 'main-brain' };
const MISSING = 'D:/设置/插件数据/worktrees/工作副本/center-t465';

/**
 * 一套够跑「验收后合并」的派活：工作副本插件给一行记录，谢绝真跑 git 的是那个记录里的目录。
 * exists：副本目录在不在；mergeErrors：工作副本插件并回去时报的冲突。
 */
function harness({ exists = false, baseCommit = '', mergeErrors = null, statusOut = '' } = {}) {
  const logs = [];
  const gitCalls = [];
  const handlers = [];
  const center = createCenterService({ now: () => 1_000 });
  const row = { taskId: 'center-t465', repoPath: 'D:/仓库', worktreePath: MISSING, baseRef: '' };
  const dispatcher = wireCenterDispatcher({
    ctx: {
      'worktrees:store': {
        getByTask: (key) => (key === 'center-t465' ? row : null),
        list: () => [row],
      },
      fs: () => ({ exists: () => Promise.resolve(exists) }),
      on: (name, fn) => {
        handlers.push({ name, fn });
        return () => undefined;
      },
      // 派活经服务读写任务中心，和插件里一样按服务名取。
      reflect: { get: (name) => (name === 'task-board:center' ? center : undefined) },
    },
    resources: {
      exec: {
        run: (_cmd, args) => {
          gitCalls.push(args.join(' '));
          return Promise.resolve({
            code: 0,
            stdout: args.includes('status') ? statusOut : '',
            stderr: '',
          });
        },
      },
      // 等副本建好那几步只等这一下，别真等半分钟。
      timer: { setTimeout: (fn) => setTimeout(fn, 1) },
    },
    // 没有成员能接：只验合并这一步，不牵出起会话。
    plan: () => null,
    freeSlots: () => 0,
    limitOf: () => 0,
    labelOf: (memberId) => memberId,
    duty: () => ({}),
    resting: () => false,
    paused: () => false,
    emitAcp: () => undefined,
    emitWorktree: (op, payload) => {
      if (op !== 'merge') return;
      for (const handler of handlers) {
        if (handler.name !== 'worktrees/state') continue;
        handler.fn({
          state: {
            op: 'merge',
            merge: { taskId: payload.taskId },
            errors: mergeErrors ?? [],
          },
        });
      }
    },
    promptCheckpoint: () => undefined,
    startAndPrompt: () => undefined,
    dispatchRulesService: () => null,
    runningCountsByMember: () => ({}),
    log: (text) => logs.push(text),
  });
  void baseCommit;
  return { center, dispatcher, logs, gitCalls };
}

/** 已验收的一件：工作副本记录在，起点提交按传进来的填；下游 t467 等它。 */
function accepted(env, { baseCommit = '' } = {}) {
  const first = env.center.publish(SCHEDULER, {
    title: '改甲',
    goal: '甲能用',
    repoPath: 'D:/仓库',
    writeScope: ['src'],
    steps: ['改 src/a.ts'],
    verify: '跑单测',
  });
  const second = env.center.publish(SCHEDULER, {
    title: '改乙',
    goal: '乙能用',
    repoPath: 'D:/仓库',
    writeScope: ['src/b.ts'],
    steps: ['改 src/b.ts'],
    verify: '跑单测',
    dependsOn: [first.task.id],
  });
  const taskId = first.task.id;
  env.center.claim(DISPATCHER, { memberId: 'feng', sessionId: 's-1', taskId, model: 'm-main' });
  env.center.attachWorktree(DISPATCHER, {
    taskId,
    worktreePath: MISSING,
    baseCommit,
    targetBranch: '',
  });
  env.center.submit(DISPATCHER, { taskId, summary: '改好了', changedFiles: ['src/a.ts'] });
  env.center.accept(SCHEDULER, { taskId, note: '看过改动' });
  return { taskId, nextId: second.task.id };
}

describe('验收后合并工作副本', () => {
  it('工作副本从没建成时跳过合并，排在后面的不再等它', async () => {
    const env = harness({ exists: false });
    const { taskId, nextId } = accepted(env);
    expect(env.center.view().tasks.find((task) => task.id === taskId)?.merge).toMatchObject({
      status: 'pending',
    });
    expect(env.center.view().tasks.find((task) => task.id === nextId)?.blocked).toContain(
      '等前面的',
    );

    await env.dispatcher.onCenterChanged();

    expect(env.center.view().tasks.find((task) => task.id === taskId)?.merge).toMatchObject({
      status: 'merged',
      error: '',
      at: 1_000,
    });
    // 没跑 git：目录都不在，连 status 都不该去跑。
    expect(env.gitCalls).toEqual([]);
    expect(env.logs.join('\n')).toContain('工作副本没建成');
    expect(env.logs.join('\n')).toContain('跳过合并');
    // 下游的依赖判定为已满足，能派了。
    expect(env.center.view().tasks.find((task) => task.id === nextId)?.blocked).toBe('');
  });

  it('副本在、合并有冲突时照旧记成没并回去，下游继续等', async () => {
    const env = harness({ exists: true, mergeErrors: ['冲突 src/a.ts'] });
    const { taskId, nextId } = accepted(env, { baseCommit: 'c0' });

    await env.dispatcher.onCenterChanged();

    expect(env.center.view().tasks.find((task) => task.id === taskId)?.merge).toMatchObject({
      status: 'blocked',
      error: '冲突 src/a.ts',
    });
    expect(env.center.view().tasks.find((task) => task.id === nextId)?.blocked).toContain(
      '等前面的',
    );
  });

  it('副本目录在、起点没记下但有未提交改动：不跳过合并，先把改动提交进分支再并回', async () => {
    const env = harness({ exists: true, statusOut: ' M src/a.ts\n' });
    const { taskId, nextId } = accepted(env);

    await env.dispatcher.onCenterChanged();

    expect(env.center.view().tasks.find((task) => task.id === taskId)?.merge).toMatchObject({
      status: 'merged',
    });
    // 真跑了 git：把没提交的改动先提交，再交插件并回，而不是当成没建成跳过（M1：有真改动绝不静默跳过合并）。
    expect(env.gitCalls.some((call) => call.includes(' add -A'))).toBe(true);
    expect(env.gitCalls.some((call) => call.includes(' commit '))).toBe(true);
    expect(env.logs.join('\n')).not.toContain('跳过合并');
    // 下游的依赖判定为已满足，能派了。
    expect(env.center.view().tasks.find((task) => task.id === nextId)?.blocked).toBe('');
  });
});

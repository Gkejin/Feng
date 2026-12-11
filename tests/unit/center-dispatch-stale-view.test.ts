import { describe, expect, it, vi } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const NOW = 1_700_000_000_000;
const noop = () => undefined;

/** 派活依赖的其余能力都给齐，只有 view/paused 按各用例的需要造。 */
function depsOf(
  center: unknown,
  paused: () => boolean,
  start: (config: Record<string, unknown>) => unknown,
  extra: Record<string, unknown> = {},
) {
  return {
    center: () => center,
    now: () => NOW,
    paused,
    close: noop,
    prompt: noop,
    log: noop,
    setTimeout: () => ({ dispose: noop }),
    clearTimeout: noop,
    newSessionId: (_memberId: string, taskId: string) => `s-${taskId}`,
    snapshot: () => ({ head: '', dirty: {} }),
    headOf: () => '',
    start,
    prepareWorkspace: () => ({ ok: true, cwd: 'D:/副本' }),
    plan: () => ({ memberId: 'm', fallbacks: [] }),
    freeSlots: () => 10,
    limitOf: () => 10,
    labelOf: (id: string) => id,
    magpieReachable: () => true,
    memorySlots: () => 8,
    runningSessionIds: () => new Set<string>(),
    recordSkipped: noop,
    removeWorktree: () => ({ ok: true }),
    merge: () => ({ ok: true }),
    ...extra,
  };
}

/** 一件排队的活；claim 由假中心一口答应，好把暂停的后果和 claim 的暂停挡回分开看。 */
function openTask(id: string): Record<string, unknown> {
  return {
    id,
    title: '任务',
    status: 'open',
    version: 1,
    attempt: 0,
    failures: [],
    needsSplit: false,
    blocked: '',
    writeScope: [`src/${id}.ts`],
    repoPath: '',
    readOnly: true,
    claim: null,
    leaseLeftMs: null,
    pinnedMember: '',
    updatedAt: NOW,
    createdAt: NOW,
    review: null,
    dependsOn: [],
  };
}

/** 起会话悬在 await 上：期间外部暂停并重入 tick，随后这次起会话失败返回 false。 */
function staleEnv() {
  const tasks = [openTask('t1'), openTask('t2')];
  let pausedInView = false;
  let rejectStart: ((error: Error) => void) | null = null;
  const starts: string[] = [];
  const center = {
    view: () => ({ tasks, paused: pausedInView }),
    card: (id: string) => `任务卡 ${id}`,
    claim: (_actor: unknown, input: { taskId: string }) => ({
      ok: true,
      task: {
        ...openTask(input.taskId),
        claimEpoch: 1,
        claim: {
          sessionId: `s-${input.taskId}`,
          memberId: 'm',
          claimEpoch: 1,
          version: 1,
          leaseUntil: NOW + 60_000,
        },
      },
    }),
    sessionFailed: noop,
    note: noop,
    watchAlert: () => ({ ok: false, events: [] }),
    requeue: noop,
    renew: noop,
  };
  const dispatcher = createCenterDispatcher(
    depsOf(
      center,
      () => false,
      (config) => {
        const sessionId = String(config['sessionId']);
        starts.push(sessionId);
        if (starts.length === 1) {
          return new Promise<void>((_resolve, reject) => {
            rejectStart = reject;
          });
        }
        return Promise.resolve();
      },
    ),
  );
  return {
    dispatcher,
    starts,
    entered: () => rejectStart !== null,
    pause: () => {
      pausedInView = true;
    },
    failStart: () => rejectStart?.(new Error('起不来')),
  };
}

describe('派活续轮的旧视图', () => {
  it('起会话等待期间外部暂停重入、这次失败返回 false，下一轮不再接着派', async () => {
    const env = staleEnv();
    const running = env.dispatcher.tick();
    for (let i = 0; i < 20 && !env.entered(); i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(env.entered()).toBe(true);
    // 外部暂停只改任务中心那份视图，派活总开关没动；重入 tick 把 again 置上。
    env.pause();
    await env.dispatcher.tick();
    env.failStart();
    await running;
    // 旧代码第二轮复用 await 前的快照，仍看不见 paused，会把第二件也派出去。
    expect(env.starts).toEqual(['s-t1']);
  });

  it('暂停时生产 center-service 一拍不取整份视图', async () => {
    const center = createCenterService({ now: () => NOW });
    const viewSpy = vi.spyOn(center, 'view');
    const dispatcher = createCenterDispatcher(
      depsOf(
        center,
        () => true,
        () => undefined,
      ),
    );
    await dispatcher.tick();
    expect(viewSpy).toHaveBeenCalledTimes(0);
    const light = (
      center as unknown as { lightView?: () => Record<string, unknown>[] }
    ).lightView?.();
    expect(Array.isArray(light)).toBe(true);
    expect(light).toEqual([]);
  });
});

/** 领走后的任务换成 claimed 的新对象：旧快照里还是 open，正好照出「拿旧数组接着派」的毛病。 */
function claimedCopy(task: Record<string, unknown>, sessionId: string): Record<string, unknown> {
  return {
    ...task,
    status: 'claimed',
    leaseLeftMs: 60_000,
    claim: { sessionId, memberId: 'm', claimEpoch: 1, version: 1, leaseUntil: NOW + 60_000 },
  };
}

/**
 * 起会话一直悬在 await 上，等用例放行才落地；中心那份状态（暂停、作废）在等待期间由用例改。
 * 错开间隔设成 0：这样「起完一件不再接着派」只可能是查了暂停或重取了视图，不是被错开挡下的。
 */
function liveEnv() {
  let tasks: Record<string, unknown>[] = [openTask('t1'), openTask('t2')];
  const viewPaused = false;
  let gatePaused = false;
  let release: ((error: Error | null) => void) | null = null;
  const starts: string[] = [];
  const claims: string[] = [];
  const center = {
    view: () => ({ tasks, paused: viewPaused }),
    card: (id: string) => `任务卡 ${id}`,
    claim: (_actor: unknown, input: { taskId: string }) => {
      const taskId = String(input.taskId);
      claims.push(taskId);
      const sessionId = `s-${taskId}`;
      tasks = tasks.map((task) => (task['id'] === taskId ? claimedCopy(task, sessionId) : task));
      return { ok: true, task: claimedCopy(openTask(taskId), sessionId) };
    },
    sessionFailed: () => ({ ok: true, events: [] }),
    note: noop,
    watchAlert: () => ({ ok: true, events: [] }),
    requeue: noop,
    renew: noop,
  };
  const dispatcher = createCenterDispatcher(
    depsOf(
      center,
      () => gatePaused,
      (config) => {
        const sessionId = String(config['sessionId']);
        starts.push(sessionId);
        return new Promise<void>((resolve, reject) => {
          release = (error) => (error === null ? resolve() : reject(error));
        });
      },
      { staggerMs: 0 },
    ),
  );
  return {
    dispatcher,
    starts,
    claims,
    entered: () => release !== null,
    /** 总开关暂停（deps.paused 为真），任务中心那份视图的 paused 不动。 */
    pauseSwitch: () => {
      gatePaused = true;
    },
    cancel: (taskId: string) => {
      tasks = tasks.map((task) =>
        task['id'] === taskId ? { ...task, status: 'cancelled' } : task,
      );
    },
    finishStart: (error: Error | null = null) => release?.(error),
  };
}

/** 等起会话真的悬在 await 上：这时候重入 tick 才会把「等待期间外部变了」造出来。 */
async function untilEntered(env: ReturnType<typeof liveEnv>) {
  for (let i = 0; i < 20 && !env.entered(); i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  expect(env.entered()).toBe(true);
}

describe('起会话等待期间外部变了，不拿旧快照接着派', () => {
  it('等待期间总开关暂停、这次起会话失败：后面的件不再领、不再起', async () => {
    const env = liveEnv();
    const running = env.dispatcher.tick();
    await untilEntered(env);
    env.pauseSwitch();
    await env.dispatcher.tick();
    env.finishStart(new Error('起不来'));
    await running;
    // 旧代码重取视图后照旧遍历 await 前的数组，把 t2 也领了、也起了。
    expect(env.claims).toEqual(['t1']);
    expect(env.starts).toEqual(['s-t1']);
  });

  it('起会话成功后等待期间暂停：错开间隔是 0 也停手，后面的件不派', async () => {
    const env = liveEnv();
    const running = env.dispatcher.tick();
    await untilEntered(env);
    env.pauseSwitch();
    await env.dispatcher.tick();
    env.finishStart();
    await running;
    expect(env.claims).toEqual(['t1']);
    expect(env.starts).toEqual(['s-t1']);
  });

  it('等待期间后面的件被作废：不按旧快照把它领走', async () => {
    const env = liveEnv();
    const running = env.dispatcher.tick();
    await untilEntered(env);
    env.cancel('t2');
    await env.dispatcher.tick();
    env.finishStart();
    await running;
    expect(env.claims).toEqual(['t1']);
    expect(env.starts).toEqual(['s-t1']);
  });
});

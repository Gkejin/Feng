import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';

const noop = () => undefined;

type Task = Record<string, unknown>;

/**
 * 一套只看通知文案的派活环境：任务中心视图由测试给定，空位数和通知都经 deps 注入，
 * 断言的是派活发出去的那句话，改回旧行为（不叫醒）这条测试就会红。
 */
function makeDispatcher({ tasks, free = 3 }: { tasks: Task[]; free?: number }) {
  const notices: string[] = [];
  const now = { value: 1_000 };
  const center = {
    view: () => ({ tasks, paused: false }),
    note: noop,
    sessionFailed: noop,
    renew: noop,
    // 能派的件每次领都成功：每轮都派出一件，用来验证「派出了件不发」。
    claim: () => ({ ok: true, task: { ...tasks[0], claimEpoch: 1 } }),
    card: () => '',
    reassign: noop,
    stuck: noop,
    requeue: noop,
    attachWorktree: noop,
  };
  const dispatcher = createCenterDispatcher({
    center: () => center,
    plan: () => ({ memberId: 'm', fallbacks: [] }),
    freeSlots: () => 3,
    limitOf: () => 3,
    runningSessionIds: () => new Set<string>(),
    newSessionId: () => 's1',
    prepareWorkspace: () => Promise.resolve({ cwd: 'D:/副本' }),
    start: () => Promise.resolve(),
    prompt: noop,
    close: noop,
    collectChanges: () => Promise.resolve({ changedFiles: [] }),
    merge: () => Promise.resolve({ ok: true }),
    snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
    headOf: () => Promise.resolve('head-1'),
    paused: () => false,
    now: () => now.value,
    log: noop,
    recordSkipped: noop,
    queueFreeSlots: () => free,
    notifyQueueLow: (text: string) => notices.push(text),
  });
  return { dispatcher, notices };
}

const blocked = (id: string, blocked: string): Task => ({
  id,
  status: 'open',
  dispatchRequested: true,
  failures: [],
  version: 1,
  blocked,
  writeScope: ['src/a.ts'],
  title: '一件活',
});

describe('队列见底：有空位却一件也派不出时叫醒派活方', () => {
  it('空 3 位、排队都被写范围挡住：发一条按卡因汇总的提醒', async () => {
    const { dispatcher, notices } = makeDispatcher({
      tasks: [blocked('t1', '写范围被 t0 占着')],
      free: 3,
    });
    await dispatcher.tick();
    expect(notices).toEqual(['队列见底：空 3 个位，能派 0 件，卡在：写范围撞车 1']);
  });

  it('同样的空位数和卡因 10 分钟内只发一次', async () => {
    const { dispatcher, notices } = makeDispatcher({
      tasks: [blocked('t1', '写范围被 t0 占着')],
      free: 3,
    });
    await dispatcher.tick();
    await dispatcher.tick();
    expect(notices).toEqual(['队列见底：空 3 个位，能派 0 件，卡在：写范围撞车 1']);
  });

  it('卡因变了再发一条', async () => {
    const tasks: Task[] = [blocked('t1', '写范围被 t0 占着')];
    const { dispatcher, notices } = makeDispatcher({ tasks });
    await dispatcher.tick();
    expect(notices).toEqual(['队列见底：空 3 个位，能派 0 件，卡在：写范围撞车 1']);
    // 卡因从 1 件变 2 件：文案变了就再叫一次，即使还在 10 分钟内。
    tasks.push(blocked('t2', '写范围被 t0 占着'));
    await dispatcher.tick();
    expect(notices).toEqual([
      '队列见底：空 3 个位，能派 0 件，卡在：写范围撞车 1',
      '队列见底：空 3 个位，能派 0 件，卡在：写范围撞车 2',
    ]);
  });

  it('没有空位，或者派出了件，都不发', async () => {
    const noFree = makeDispatcher({
      tasks: [blocked('t1', '写范围被 t0 占着')],
      free: 0,
    });
    await noFree.dispatcher.tick();
    expect(noFree.notices).toEqual([]);

    const dispatched = makeDispatcher({
      tasks: [
        {
          id: 't1',
          status: 'open',
          dispatchRequested: true,
          failures: [],
          version: 1,
          blocked: '',
          title: '能派的活',
        },
      ],
      free: 3,
    });
    await dispatched.dispatcher.tick();
    expect(dispatched.notices).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';

type Rpc = Record<string, unknown>;
interface Task {
  id: string;
  status: string;
  [key: string]: unknown;
}
interface Center {
  tasks: Task[];
  events: Rpc[];
  finishedTotal: number;
}
interface Reporter {
  notices: Rpc[];
}
interface Push {
  alive: boolean;
  next(): Promise<void>;
  wake(): void;
  drop(): void;
  close(): void;
}
interface WatchOptions {
  sendCommand: (command: Rpc) => Promise<Rpc>;
  openStream: (reporter: Reporter) => Promise<Push | null>;
  write: (line: string) => void;
  everyMs: number;
  reconnectMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  shouldStop: () => boolean;
  reporter?: Reporter;
}

const waitUrl = new URL('../../plugins/dispatch/mcp/wait.mjs', import.meta.url).href;
const { watchStream, createStreamReporter } = (await import(waitUrl)) as unknown as {
  watchStream: (options: WatchOptions) => Promise<Reporter>;
  createStreamReporter: () => Reporter;
};

/** 假时钟：sleep 由测试亲手放行，不真等，也不自己往前走。 */
function harness() {
  let at = 0;
  let tickWaiter: (() => void) | null = null;
  return {
    now: () => at,
    sleep: (): Promise<void> =>
      new Promise((resolveSleep) => {
        tickWaiter = resolveSleep;
      }),
    tick: () => {
      const wake = tickWaiter;
      tickWaiter = null;
      wake?.();
    },
    advance: (ms: number) => {
      at += ms;
    },
  };
}

/** 假订阅：wake 算来一件推送，drop 模拟断线（先叫醒再判 alive）。 */
function fakeStream() {
  let waiter: (() => void) | null = null;
  const stream: Push = {
    alive: true,
    next: () =>
      new Promise<void>((resolveNext) => {
        waiter = resolveNext;
      }),
    wake: () => {
      const wake = waiter;
      waiter = null;
      wake?.();
    },
    drop: () => {
      stream.alive = false;
      stream.wake();
    },
    close: () => {
      stream.alive = false;
    },
  };
  return stream;
}

function stateReply(center: Center) {
  return { states: { 'task-board/state': { state: { center } } } };
}

/** 一整套盯输出：回执、订阅、写出都给假的，跑在内存里。 */
function setup(tasks: Task[], events: Rpc[] = []) {
  const clock = harness();
  const lines: string[] = [];
  const streams: Push[] = [];
  let lookedUp: Task[] = [];
  let stop = false;
  let onConnect: (() => void) | null = null;
  const center: Center = { tasks, events, finishedTotal: 0 };
  const sendCommand = (command: Rpc): Promise<Rpc> => {
    const payload = (command['payload'] ?? {}) as Rpc;
    if (payload['op'] === 'center' && payload['action'] === 'lookup') {
      return Promise.resolve(
        stateReply({
          ...center,
          lastResult: { requestId: payload['requestId'], tasks: lookedUp },
        } as unknown as Center),
      );
    }
    return Promise.resolve(stateReply(center));
  };
  const openStream = (): Promise<Push | null> => {
    const extra = onConnect;
    onConnect = null;
    extra?.();
    const stream = fakeStream();
    streams.push(stream);
    return Promise.resolve(stream);
  };
  const reporter = createStreamReporter();
  const running = watchStream({
    sendCommand,
    openStream,
    write: (line) => lines.push(line),
    everyMs: 600_000,
    reconnectMs: 1,
    ...clock,
    shouldStop: () => stop,
    reporter,
  });
  const settle = async () => new Promise<void>((done) => setTimeout(done, 0));
  const finish = async () => {
    stop = true;
    streams[streams.length - 1]?.wake();
    await running;
  };
  return {
    lines,
    streams,
    reporter,
    center,
    settle,
    finish,
    setLookedUp: (found: Task[]) => {
      lookedUp = found;
    },
    setOnConnect: (callback: () => void) => {
      onConnect = callback;
    },
    clock,
  };
}

describe('wait.mjs --stream 后台盯输出', () => {
  it('来两件推送打两行：一件交回、一件卡住', async () => {
    const tasks: Task[] = [
      { id: 't1', status: 'claimed' },
      { id: 't2', status: 'claimed' },
    ];
    const h = setup(tasks);
    await h.settle();
    expect(h.lines).toEqual([]);

    tasks[0]!.status = 'submitted';
    tasks[0]!['review'] = { note: '改完了' };
    h.streams[0]!.wake();
    await h.settle();

    tasks[1]!.status = 'stuck';
    tasks[1]!['stuckReason'] = '等成员回话';
    h.streams[0]!.wake();
    await h.settle();

    expect(h.lines).toHaveLength(2);
    expect(h.lines[0]).toMatch(/ t1 交回：/);
    expect(h.lines[0]).toContain('改完了');
    expect(h.lines[1]).toMatch(/ t2 卡住：/);
    expect(h.lines[1]).toContain('等成员回话');
    await h.finish();
  });

  it('同一件同一类 10 秒内只打一行，过了 10 秒才算新的一件', async () => {
    const tasks: Task[] = [{ id: 't3', status: 'claimed' }];
    const h = setup(tasks);
    await h.settle();

    tasks[0]!.status = 'submitted';
    h.streams[0]!.wake();
    await h.settle();
    expect(h.lines).toHaveLength(1);

    h.clock.advance(1_000);
    h.streams[0]!.wake();
    await h.settle();
    expect(h.lines).toHaveLength(1);

    h.clock.advance(10_000);
    tasks[0]!.status = 'accepted';
    h.streams[0]!.wake();
    await h.settle();
    expect(h.lines).toHaveLength(2);
    await h.finish();
  });

  it('断线重连后按任务状态补上漏掉的', async () => {
    const tasks: Task[] = [
      { id: 't4', status: 'claimed' },
      { id: 't5', status: 'claimed' },
    ];
    const h = setup(tasks);
    await h.settle();

    h.setOnConnect(() => {
      // 断线这段时间：一件交回了，另一件结束得连广播里都没了，只能按编号补查。
      tasks[0]!.status = 'submitted';
      tasks[0]!['review'] = { note: '断线时交回' };
      tasks.splice(1, 1);
      h.setLookedUp([{ id: 't5', status: 'failed', failureReason: '会话崩了' }]);
    });
    h.streams[0]!.drop();
    await h.settle();
    h.clock.tick(); // 放行重连那一次等待
    await h.settle();

    expect(h.streams).toHaveLength(2);
    expect(h.lines).toHaveLength(2);
    expect(h.lines[0]).toMatch(/ t4 交回：/);
    expect(h.lines[1]).toMatch(/ t5 出错：/);
    expect(h.lines[1]).toContain('会话崩了');
    await h.finish();
  });

  it('dispatch_notice 也打一行，同样按 10 秒去重', async () => {
    const h = setup([{ id: 't6', status: 'claimed' }]);
    await h.settle();

    h.reporter.notices.push({
      kind: 'member_failed',
      status: 'stuck',
      message: '成员起不来',
      taskId: 't6',
      at: 1,
    });
    h.streams[0]!.wake();
    await h.settle();
    expect(h.lines).toHaveLength(1);
    expect(h.lines[0]).toMatch(/ t6 派活通知：/);
    expect(h.lines[0]).toContain('成员起不来');

    h.clock.advance(1_000);
    h.reporter.notices.push({
      kind: 'member_failed',
      status: 'stuck',
      message: '成员又起不来',
      taskId: 't6',
      at: 2,
    });
    h.streams[0]!.wake();
    await h.settle();
    expect(h.lines).toHaveLength(1);
    await h.finish();
  });
});

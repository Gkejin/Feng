import { describe, expect, it } from 'vitest';

type Rpc = Record<string, unknown>;
const waitUrl = new URL('../../plugins/dispatch/mcp/wait.mjs', import.meta.url).href;
const batchUrl = new URL('../../plugins/dispatch/mcp/batch-wait.mjs', import.meta.url).href;

interface BatchVerdict {
  kind: string;
}
interface BatchResult {
  code: number;
  output: string;
  verdict: BatchVerdict;
}
interface BatchOptions {
  taskIds: string[];
  timeoutMs: number;
  everyMs: number;
  sendCommand: (command: Rpc) => Promise<Rpc>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  interrupts?: Promise<{ kind: string; reason: string }>;
}

const { waitForBatch } = (await import(batchUrl)) as unknown as {
  waitForBatch: (options: BatchOptions) => Promise<BatchResult>;
};
const { parseArgs } = (await import(waitUrl)) as unknown as {
  parseArgs: (argv: string[]) => Rpc;
};

/** 假时钟：不真等，sleep 一次就往前走一格。 */
function fakeClock() {
  let at = 0;
  return {
    now: () => at,
    sleep: (ms: number) => {
      at += ms;
      return Promise.resolve();
    },
  };
}

interface BoardOptions {
  tasks?: Rpc[];
  decisions?: Rpc[];
  paused?: boolean;
  dispatchRecords?: Rpc[];
  dispatchFailures?: Rpc[];
  deferredTaskIds?: string[];
}

/** 一条回执：任务中心那一截（未结束的件、暂停、决策门）加上派活的回执。 */
function boardReply(options: BoardOptions = {}) {
  return {
    plugins: [],
    states: {
      'task-board/state': {
        state: {
          center: {
            tasks: options.tasks ?? [],
            events: [],
            paused: options.paused === true,
          },
          decisions: options.decisions ?? [],
        },
      },
      'dispatch/state': {
        state: {
          dispatchRecords: options.dispatchRecords ?? [],
          dispatchFailures: options.dispatchFailures ?? [],
          deferredTaskIds: options.deferredTaskIds ?? [],
        },
      },
    },
  };
}

function taskOf(id: string, status: string, extra: Rpc = {}): Rpc {
  return { id, title: '改' + id, status, ...extra };
}

/** 已交回的件：带提交号和改动落点（工作副本）。 */
function returnedTask(id: string): Rpc {
  return taskOf(id, 'accepted', {
    submission: { commit: 'abc1234' },
    workspace: { path: 'D:/repo/副本-' + id },
  });
}

const HALF_HOUR = 1_800_000;

describe('一批一起等：wait.mjs --batch', () => {
  it('这一批都交回：退出 0，清单里每件带状态、提交号、交回路径', async () => {
    const clock = fakeClock();
    const reply = boardReply({ tasks: [returnedTask('t1'), returnedTask('t2')] });
    const result = await waitForBatch({
      taskIds: ['t1', 't2'],
      timeoutMs: HALF_HOUR,
      everyMs: 60_000,
      sendCommand: () => Promise.resolve(reply),
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.code).toBe(0);
    expect(result.verdict.kind).toBe('all_returned');
    expect(result.output).toContain('都交回了');
    expect(result.output).toContain('状态：accepted（已通过）');
    expect(result.output).toContain('提交号：abc1234');
    expect(result.output).toContain('交回路径：D:/repo/副本-t1');
  });

  it('单件交回不退：另一件还在做就接着等，到上限才回', async () => {
    const clock = fakeClock();
    const reply = boardReply({ tasks: [returnedTask('t1'), taskOf('t2', 'claimed')] });
    const result = await waitForBatch({
      taskIds: ['t1', 't2'],
      timeoutMs: HALF_HOUR,
      everyMs: 60_000,
      sendCommand: () => Promise.resolve(reply),
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.code).toBe(2);
    expect(result.output).toContain('还没全交回（已交回 1/2 件）');
    expect(result.output).toContain('t1：已交回');
    expect(result.output).toContain('t2：进行中');
  });

  it('有未决决策门：退出 3，带上要拍板的问题', async () => {
    const clock = fakeClock();
    const reply = boardReply({
      tasks: [taskOf('t1', 'claimed')],
      decisions: [
        { id: 'gate-1', taskId: 't1', status: 'open', question: '改哪一份？', options: [] },
      ],
    });
    const result = await waitForBatch({
      taskIds: ['t1'],
      timeoutMs: HALF_HOUR,
      everyMs: 60_000,
      sendCommand: () => Promise.resolve(reply),
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.code).toBe(3);
    expect(result.verdict.kind).toBe('decision');
    expect(result.output).toContain('要你拍板');
    expect(result.output).toContain('改哪一份？');
  });

  it('决策门已拍板（resolved）：不算要拍板，接着等', async () => {
    const clock = fakeClock();
    const reply = boardReply({
      tasks: [taskOf('t1', 'claimed')],
      decisions: [
        { id: 'gate-1', taskId: 't1', status: 'resolved', question: '改哪一份？', options: [] },
      ],
    });
    const result = await waitForBatch({
      taskIds: ['t1'],
      timeoutMs: 0.2 * 60_000,
      everyMs: 1_000,
      sendCommand: () => Promise.resolve(reply),
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.code).toBe(2);
  });

  it('件被取消了：失败到最终，退出 1，带上原因', async () => {
    const clock = fakeClock();
    const reply = boardReply({
      tasks: [taskOf('t1', 'cancelled', { cancelReason: '用户取消：换成别的做法' })],
    });
    const result = await waitForBatch({
      taskIds: ['t1'],
      timeoutMs: HALF_HOUR,
      everyMs: 60_000,
      sendCommand: () => Promise.resolve(reply),
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain('失败到最终');
    expect(result.output).toContain('用户取消：换成别的做法');
  });

  it('派出、排队还没交回：只记不退，到上限才回', async () => {
    const clock = fakeClock();
    const reply = boardReply({
      tasks: [taskOf('t1', 'open', { blocked: '等前面的 t0 通过' })],
      dispatchRecords: [{ taskId: 't2', memberId: 'codex' }],
      deferredTaskIds: ['t2'],
    });
    const result = await waitForBatch({
      taskIds: ['t1', 't2'],
      timeoutMs: HALF_HOUR,
      everyMs: 60_000,
      sendCommand: () => Promise.resolve(reply),
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.code).toBe(2);
    expect(result.output).toContain('t1：排队中');
  });

  it('在做的件不叫醒：只记不退', async () => {
    const clock = fakeClock();
    const reply = boardReply({ tasks: [taskOf('t1', 'claimed')] });
    const result = await waitForBatch({
      taskIds: ['t1'],
      timeoutMs: HALF_HOUR,
      everyMs: 60_000,
      sendCommand: () => Promise.resolve(reply),
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.code).toBe(2);
    expect(result.output).not.toContain('自动派给成员');
  });

  it('被停下放回排队的件：没人会再派，退出 1', async () => {
    const clock = fakeClock();
    const reply = boardReply({ tasks: [taskOf('t1', 'open', { held: true })] });
    const result = await waitForBatch({
      taskIds: ['t1'],
      timeoutMs: HALF_HOUR,
      everyMs: 60_000,
      sendCommand: () => Promise.resolve(reply),
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.code).toBe(1);
    expect(result.verdict.kind).toBe('no_redispatch');
    expect(result.output).toContain('停下');
  });

  it('有件等重排：任务中心不自动派，没人可派，退出 1', async () => {
    const clock = fakeClock();
    const reply = boardReply({ tasks: [taskOf('t1', 'replan')] });
    const result = await waitForBatch({
      taskIds: ['t1'],
      timeoutMs: HALF_HOUR,
      everyMs: 60_000,
      sendCommand: () => Promise.resolve(reply),
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.code).toBe(1);
    expect(result.verdict.kind).toBe('no_redispatch');
    expect(result.output).toContain('重派不了');
  });

  it('被叫停：先输出一行「等待中断」再退', async () => {
    const clock = fakeClock();
    const reply = boardReply({ tasks: [taskOf('t1', 'claimed')] });
    let wake: () => void = () => undefined;
    const interrupts = new Promise<{ kind: string; reason: string }>((done) => {
      wake = () => done({ kind: 'interrupted', reason: '进程被杀（SIGTERM）' });
    });
    const result = await waitForBatch({
      taskIds: ['t1'],
      timeoutMs: HALF_HOUR,
      everyMs: 60_000,
      sendCommand: () => {
        wake();
        return Promise.resolve(reply);
      },
      sleep: clock.sleep,
      now: clock.now,
      interrupts,
    });
    expect(result.code).toBe(2);
    expect(result.output.trim()).toBe('等待中断：进程被杀（SIGTERM）');
  });
});

describe('命令行参数：--batch', () => {
  it('--batch 后面收一批编号，超时和间隔照旧', () => {
    const args = parseArgs(['--batch', 't1', 't2', '--timeout-min', '5', '--every-sec=30']);
    expect(args['batch']).toEqual(['t1', 't2']);
    expect(args['timeoutMs']).toBe(300_000);
    expect(args['everyMs']).toBe(30_000);
  });

  it('不给 --batch 时还是单件用法', () => {
    const args = parseArgs(['t3']);
    expect(args['taskId']).toBe('t3');
    expect(args['batch']).toBeUndefined();
    expect(args['timeoutMs']).toBe(90 * 60_000);
  });

  it('--batch 后面没编号、单件和一批一起给：都报错', () => {
    expect(() => parseArgs(['--batch'])).toThrow();
    expect(() => parseArgs(['t1', '--batch', 't2'])).toThrow();
  });
});

import { describe, expect, it } from 'vitest';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';

type Rpc = Record<string, unknown>;
interface Notice {
  kind: string;
  message: string;
  at: string;
  taskId: string;
}

const START = Date.parse('2025-01-01T00:00:00Z');
const QUEUE_LOW = '队列见底了，该补卡了';

async function ready(options: Record<string, unknown>) {
  const server = createMcpServer(options);
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return server;
}

async function call(server: Awaited<ReturnType<typeof ready>>, name: string, args: Rpc) {
  return (await server.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as { result?: { content: { text: string }[]; isError: boolean }; error?: unknown };
}

function valueOf(reply: Awaited<ReturnType<typeof call>>): Rpc & { notices: Notice[] } {
  return JSON.parse(reply.result!.content[0]!.text) as Rpc & { notices: Notice[] };
}

/** 无编号的队列见底通知：和派活插件推出去的那一帧同形。 */
function queueLowFrame(at: number) {
  return {
    push: 'dispatch_notice',
    payload: {
      kind: 'queue_low',
      status: 'idle',
      message: QUEUE_LOW,
      taskId: '',
      at,
    },
  };
}

function boardOf(statusById: Record<string, string>) {
  return {
    states: {
      'task-board/state': {
        state: {
          center: {
            tasks: Object.entries(statusById).map(([id, status]) => ({
              id,
              title: id,
              status,
              // 进行中的件要有领取记录和未到期的租约，免得 sweep 当场判失联。
              claim: {
                memberId: 'feng',
                sessionId: 's1',
                leaseUntil: START + 60 * 60_000,
                bySelf: false,
              },
              review: { note: '做完了' },
              updatedAt: START,
            })),
            events: [],
            finishedTotal: 0,
          },
        },
      },
    },
  };
}

const expectedNotice: Notice = {
  kind: 'queue_low',
  message: QUEUE_LOW,
  at: new Date(START + 1_000).toISOString(),
  taskId: '',
};

describe('等交回时收到的派活通知', () => {
  it('task_wait：等 t1 时来一条无编号 queue_low，记进通知栏且不当成 t1 交回', async () => {
    let queries = 0;
    const frames: Rpc[] = [
      queueLowFrame(START + 1_000),
      { push: 'task_changed', payload: { taskId: 't1' } },
    ];
    let index = 0;
    const server = await ready({
      sendCommand: () => {
        queries += 1;
        return Promise.resolve(boardOf({ t1: queries >= 3 ? 'submitted' : 'claimed' }));
      },
      // 时钟不走、兜底 never：只有推送帧能把等待推进，通知帧本身不能把 claimed 当交回。
      now: () => START,
      sleep: () => new Promise<void>(() => undefined),
      pushStream: (taskId: string) => {
        expect(taskId).toBe('t1');
        return {
          next: () =>
            index < frames.length
              ? Promise.resolve(frames[index++])
              : new Promise<void>(() => undefined),
          close: () => undefined,
        };
      },
    });
    const reply = await call(server, 'task_wait', { taskId: 't1', maxMinutes: 5 });
    expect(reply.result?.isError).toBe(false);
    const value = valueOf(reply);
    expect(value.notices).toEqual([expectedNotice]);
    expect(value).toMatchObject({ taskId: 't1', returned: true, status: 'submitted' });
  });

  it('task_wait：watch_alert 当场唤醒，回执带齐任务和现场', async () => {
    let queries = 0;
    let index = 0;
    const frames: Rpc[] = [
      {
        push: 'watch_alert',
        payload: {
          taskId: 't1',
          kind: 'hung',
          reason: '90 秒没心跳',
          detail: '疑似卡死，未停进程',
          stuckReason: '命令跑太久',
          command: ['node', 'long.mjs'],
          tailOutput: 'tail-1',
          at: START + 1000,
        },
      },
    ];
    const server = await ready({
      sendCommand: () => {
        queries += 1;
        return Promise.resolve(boardOf({ t1: 'claimed' }));
      },
      // 时钟不走、兜底 never：只有预警帧能把等待推进。
      now: () => START,
      sleep: () => new Promise<void>(() => undefined),
      pushStream: (taskId: string) => {
        expect(taskId).toBe('t1');
        return {
          next: () =>
            index < frames.length
              ? Promise.resolve(frames[index++])
              : new Promise<void>(() => undefined),
          close: () => undefined,
        };
      },
    });
    const reply = await call(server, 'task_wait', { taskId: 't1', maxMinutes: 5 });
    expect(reply.result?.isError).toBe(false);
    expect(queries).toBeGreaterThan(0);
    const base = valueOf(reply);
    const watchAlert = (base as unknown as { watchAlert?: Rpc }).watchAlert ?? {};
    expect(base).toMatchObject({ taskId: 't1', returned: false, status: 'claimed' });
    expect(watchAlert).toMatchObject({
      taskId: 't1',
      kind: 'hung',
      reason: '90 秒没心跳',
      stuckReason: '命令跑太久',
      command: 'node long.mjs',
      tailOutput: 'tail-1',
    });
    const text = String(base['text']);
    for (const part of ['t1', 'hung', '90 秒没心跳', 'node long.mjs', 'tail-1']) {
      expect(text).toContain(part);
    }
  });

  it('task_wait_batch：等一批时来一条 watch_alert，整批当场回来报预警', async () => {
    let given = false;
    const server = await ready({
      sendCommand: () => Promise.resolve(boardOf({ t1: 'claimed', t2: 'claimed' })),
      now: () => START,
      sleep: () => new Promise<void>(() => undefined),
      pushStream: () => ({
        next: () => {
          if (given) return new Promise<void>(() => undefined);
          given = true;
          return Promise.resolve({
            push: 'watch_alert',
            payload: {
              taskId: 't2',
              kind: 'no_progress',
              reason: '10 分钟没进展',
              detail: '停在写文件这一步',
              stuckReason: '写不动',
              command: 'npm test',
              tailOutput: '最后一段输出',
              at: START + 1000,
            },
          });
        },
        close: () => undefined,
      }),
    });
    const reply = await call(server, 'task_wait_batch', { taskIds: ['t1', 't2'], maxMinutes: 5 });
    expect(reply.result?.isError).toBe(false);
    const base = valueOf(reply);
    const watchAlert = (base as unknown as { watchAlert?: Rpc }).watchAlert ?? {};
    expect(base).toMatchObject({ verdict: 'watch_alert', returned: false });
    expect(watchAlert).toMatchObject({
      taskId: 't2',
      kind: 'no_progress',
      reason: '10 分钟没进展',
      command: 'npm test',
      tailOutput: '最后一段输出',
    });
    expect(String(base['text'])).toContain('预警：任务 t2');
  });

  it('task_wait_batch：等一批时来一条无编号 queue_low，记进通知栏且不当成交回', async () => {
    let now = START;
    let queries = 0;
    let given = false;
    const server = await ready({
      sendCommand: () => {
        queries += 1;
        const status = queries >= 2 ? 'submitted' : 'claimed';
        return Promise.resolve(boardOf({ t1: status, t2: status }));
      },
      now: () => now,
      sleep: (ms: number) => {
        now += ms;
        return Promise.resolve();
      },
      pushStream: () => ({
        next: () => {
          if (given) return new Promise<void>(() => undefined);
          given = true;
          return Promise.resolve(queueLowFrame(START + 1_000));
        },
        close: () => undefined,
      }),
    });
    const reply = await call(server, 'task_wait_batch', { taskIds: ['t1', 't2'], maxMinutes: 5 });
    expect(reply.result?.isError).toBe(false);
    const value = valueOf(reply);
    expect(value.notices).toEqual([expectedNotice]);
    expect(value).toMatchObject({ returned: true, verdict: 'all_returned' });
  });
});

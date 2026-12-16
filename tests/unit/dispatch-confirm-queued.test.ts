import { describe, expect, it } from 'vitest';
import { DISPATCH_QUEUED_TEXT, createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';

/**
 * 走查第 100 条：派活给风，任务已经进了任务中心、状态是排队中，派活命令 20 秒内没等到派活记录，
 * 就报「派活程序没留下任何记录」判失败，派活方以为没派出去又派一次。
 * 改后：任务中心里排着这件（点名派过，或这次新建的）就回「已派出、排队中」，不判失败；
 * 两边都一点痕迹没有的才照旧报失败。
 */
type Rpc = Record<string, unknown>;

const NO_DISPATCH_RECORD: Rpc = {
  'dispatch/state': { state: { dispatchFailures: [], dispatchRecords: [], deferredTaskIds: [] } },
};

function centerWith(task: Rpc | null): Rpc {
  return {
    states: {
      ...NO_DISPATCH_RECORD,
      'task-board/state': {
        state: { center: { finishedTotal: 0, tasks: task === null ? [] : [task] }, tasks: [] },
      },
    },
  };
}

async function ready(sendCommand: (command: Rpc) => Promise<unknown>) {
  // 假时钟：确认那段里每拍一秒，睡一下就把钟拨过去，不真等。
  let clock = 0;
  const server = createMcpServer({
    sendCommand,
    now: () => clock,
    sleep: (ms: number) => {
      clock += ms;
      return Promise.resolve();
    },
  });
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return server;
}

async function dispatch(server: Awaited<ReturnType<typeof ready>>, args: Rpc) {
  const response = (await server.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'dispatch_task', arguments: args },
  })) as { result: { content: { text: string }[]; isError: boolean } };
  return {
    isError: response.result.isError,
    value: JSON.parse(response.result.content[0]!.text) as Rpc,
  };
}

describe('派活确认：任务中心里排着就回已派出排队中', () => {
  it('这次派活新建的件在任务中心排着、派活还没记下：回已派出排队中，不判失败', async () => {
    // 派活那边起会话还没回来（没有派活记录），任务中心里这件是发命令之后建的、排队中。
    const server = await ready(() =>
      Promise.resolve(
        centerWith({
          id: 't3000',
          status: 'open',
          dispatchRequested: false,
          createdAt: Date.now() + 60_000,
          updatedAt: Date.now() + 60_000,
        }),
      ),
    );
    const { isError, value } = await dispatch(server, {
      taskId: 't3000',
      title: '查资料',
      text: '查',
    });

    expect(isError).toBe(false);
    expect(value['status']).toBe('queued');
    expect(String(value['note'])).toContain(DISPATCH_QUEUED_TEXT);
    expect(value['error']).toBeUndefined();
  });

  it('早就在任务中心排着、点名派过（等名额）：照实回已派出排队中，带上排队原因', async () => {
    const before = Date.now() - 10 * 60_000;
    const server = await ready(() =>
      Promise.resolve(
        centerWith({
          id: 't3001',
          status: 'open',
          dispatchRequested: true,
          blocked: '同时在跑的会话满了，等空位',
          createdAt: before,
          updatedAt: before,
        }),
      ),
    );
    const { isError, value } = await dispatch(server, {
      taskId: 't3001',
      title: '查资料',
      text: '查',
    });

    expect(isError).toBe(false);
    expect(value['status']).toBe('queued');
    expect(String(value['note'])).toContain('等空位');
  });

  it('派活排进待派队列：回执也带已派出排队中这句', async () => {
    const server = await ready(() =>
      Promise.resolve({
        states: {
          'dispatch/state': {
            state: {
              dispatchFailures: [],
              dispatchRecords: [{ taskId: 't3002', memberId: 'feng', reason: '额度用完，等重置' }],
              deferredTaskIds: ['t3002'],
            },
          },
        },
      }),
    );
    const { isError, value } = await dispatch(server, {
      taskId: 't3002',
      title: '查资料',
      text: '查',
    });

    expect(isError).toBe(false);
    expect(value['status']).toBe('queued');
    expect(String(value['note'])).toContain(DISPATCH_QUEUED_TEXT);
    expect(String(value['note'])).toContain('额度用完');
  });

  it('风几秒就领走：任务中心那件进行中、发出后动过，回派出', async () => {
    const server = await ready(() =>
      Promise.resolve(
        centerWith({
          id: 't3003',
          status: 'claimed',
          createdAt: 1,
          updatedAt: Date.now() + 60_000,
        }),
      ),
    );
    const { isError, value } = await dispatch(server, {
      taskId: 't3003',
      title: '查资料',
      text: '查',
    });

    expect(isError).toBe(false);
    expect(value['status']).toBe('dispatched');
  });

  it('先发布、命令半路丢了：一直排着、没人点名派、也不是这次建的，照旧报失败', async () => {
    const before = Date.now() - 60_000;
    const server = await ready(() =>
      Promise.resolve(
        centerWith({
          id: 't3004',
          status: 'open',
          dispatchRequested: false,
          createdAt: before,
          updatedAt: before,
        }),
      ),
    );
    const { isError, value } = await dispatch(server, {
      taskId: 't3004',
      title: '查资料',
      text: '查',
    });

    expect(isError).toBe(true);
    expect(value['status']).toBe('failed');
  });

  it('发命令之后被作废的不算送到：照旧报失败，不说排着', async () => {
    const server = await ready(() =>
      Promise.resolve(
        centerWith({
          id: 't3005',
          status: 'cancelled',
          createdAt: 1,
          updatedAt: Date.now() + 60_000,
        }),
      ),
    );
    const { isError, value } = await dispatch(server, {
      taskId: 't3005',
      title: '查资料',
      text: '查',
    });

    expect(isError).toBe(true);
    expect(value['status']).toBe('failed');
  });

  it('两边都一点痕迹没有：照旧报失败', async () => {
    const server = await ready(() => Promise.resolve(centerWith(null)));
    const { isError, value } = await dispatch(server, {
      taskId: 't3006',
      title: '查资料',
      text: '查',
    });

    expect(isError).toBe(true);
    expect(String(value['error'])).toContain('没留下任何记录');
  });
});

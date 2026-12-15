import { describe, expect, it } from 'vitest';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';

/**
 * dispatch_task 超时：管道那头已换新连接补发过一次还是没回话，就当场报失败带原因，
 * 带上任务号和请求号，同一个请求号重试时还是同一件（派活按请求号认得出，不会起第二条会话）。
 * 送到了但回执里没这件的记录：隔一秒问一次派活状态，等到有下落照实回，20 秒一点痕迹都没有就报失败
 * （2026-12-14 mcp-21592-1797262989525：派了没下文，task_wait 干等 30 分钟）。
 */
type Rpc = Record<string, unknown>;

const EMPTY_SNAPSHOT: Rpc = {
  states: {
    'dispatch/state': { state: { dispatchFailures: [], dispatchRecords: [], deferredTaskIds: [] } },
  },
};

async function ready(sendCommand: (command: Rpc) => Promise<unknown>) {
  // 假时钟：确认那 20 秒里每拍一秒，睡一下就把钟拨过去，不真等。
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

async function call(server: Awaited<ReturnType<typeof ready>>, args: Rpc) {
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

/** 派活管道超时：server.mjs 的 timeoutError 给写命令挂 writeTimeout。 */
function writeTimeout(): Error {
  return Object.assign(new Error('派活命令已送出、基座还没回话，会话可能已经起来了'), {
    writeTimeout: true,
    requestId: '',
  });
}

describe('dispatch_task 超时与重试', () => {
  it('补发后还是超时：当场报失败带原因，带任务号和请求号', async () => {
    const server = await ready(() => Promise.reject(writeTimeout()));
    const { isError, value } = await call(server, { title: '整理周报', text: '列出来' });

    expect(isError).toBe(true);
    expect(value['status']).toBe('failed');
    expect(String(value['error'])).toContain('没等到风回话');
    expect(typeof value['taskId']).toBe('string');
    expect(typeof value['requestId']).toBe('string');
    expect(String(value['note'])).toContain('requestId');
  });

  it('照回包带同一个请求号重试：两次发的命令是同一个任务号、同一个请求号', async () => {
    const sent: Rpc[] = [];
    const server = await ready((command) => {
      sent.push(command);
      return Promise.resolve(EMPTY_SNAPSHOT);
    });
    const first = await call(server, {
      title: '整理周报',
      text: '列出来',
      requestId: 'mcp-dispatch-same',
    });
    const second = await call(server, {
      title: '整理周报',
      text: '列出来',
      requestId: 'mcp-dispatch-same',
    });

    expect(first.value['taskId']).toBe(second.value['taskId']);
    // 两次都一点痕迹没有：报失败，别回「没确认」让调用方干等。
    expect(first.isError).toBe(true);
    expect(String(first.value['error'])).toContain('没留下任何记录');
    const dispatches = sent.filter((command) => (command['payload'] as Rpc)['op'] === 'dispatch');
    expect(dispatches).toHaveLength(2);
    for (const command of dispatches) {
      const payload = command['payload'] as Rpc;
      expect(payload['requestId']).toBe('mcp-dispatch-same');
      expect(payload['taskId']).toBe(first.value['taskId']);
    }
  });

  it('调用方自己给了任务号就照它用，请求号照样带上', async () => {
    const sent: Rpc[] = [];
    const server = await ready((command) => {
      sent.push(command);
      return Promise.resolve(EMPTY_SNAPSHOT);
    });
    await call(server, { taskId: 't2300', title: '整理周报', text: '列出来' });

    const payload = sent[0]?.['payload'] as Rpc;
    expect(payload['taskId']).toBe('t2300');
    expect(typeof payload['requestId']).toBe('string');
  });

  it('送到时回执里还没这件：等到派活记下这件就照实回派出', async () => {
    let polls = 0;
    const server = await ready((command) => {
      const payload = command['payload'] as Rpc;
      if (payload['op'] === 'state') polls += 1;
      if (polls < 3) return Promise.resolve(EMPTY_SNAPSHOT);
      return Promise.resolve({
        states: {
          'dispatch/state': {
            state: {
              dispatchFailures: [],
              dispatchRecords: [{ taskId: 't2400', memberId: 'feng' }],
              deferredTaskIds: [],
            },
          },
        },
      });
    });
    const { isError, value } = await call(server, {
      taskId: 't2400',
      title: '整理周报',
      text: '列出来',
    });

    expect(isError).toBe(false);
    expect(value['status']).toBe('dispatched');
    expect(polls).toBe(3);
  });

  it('先发布再带编号派：任务中心里本来就有这件不算数，发出后它动过（派出、被领）才回派出', async () => {
    const centerWith = (task: Rpc): Rpc => ({
      states: {
        ...(EMPTY_SNAPSHOT['states'] as Rpc),
        'task-board/state': { state: { center: { tasks: [task] }, tasks: [] } },
      },
    });
    const before = Date.now() - 60_000;
    // 派活命令半路丢了：任务中心里只有发布时那份，20 秒都没动过。
    const lost = await ready(() =>
      Promise.resolve(
        centerWith({ id: 't2500', status: 'open', dispatchRequested: false, updatedAt: before }),
      ),
    );
    const missing = await call(lost, { taskId: 't2500', title: '整理周报', text: '列出来' });
    expect(missing.isError).toBe(true);
    expect(missing.value['status']).toBe('failed');
    expect(String(missing.value['error'])).toContain('没留下任何记录');

    // 送到了：这件在发出之后被点名派出（dispatchRequested、updatedAt 都是新的），还排着等名额：
    // 照实回「已派出、排队中」，不当失败（走查第 100 条）。
    let polls = 0;
    const arrived = await ready((command) => {
      const payload = command['payload'] as Rpc;
      if (payload['op'] === 'state') polls += 1;
      return Promise.resolve(
        polls < 2
          ? centerWith({ id: 't2501', status: 'open', dispatchRequested: false, updatedAt: before })
          : centerWith({
              id: 't2501',
              status: 'open',
              dispatchRequested: true,
              updatedAt: Date.now() + 1,
            }),
      );
    });
    const sent = await call(arrived, { taskId: 't2501', title: '整理周报', text: '列出来' });
    expect(sent.isError).toBe(false);
    expect(sent.value['status']).toBe('queued');
  });

  it('风几秒就做完验收、广播里已没有这件：按编号单独取，发出后动过就回派出，不误报失败', async () => {
    // 2026-12-15 mcp-3088-1797328580356：派给风，风 20 秒内做完验收，广播只带未结束的件，
    // 回包里又恰好没带任务中心状态，确认看不到，工具回「20 秒内没留下任何记录」。
    const lookups: Rpc[] = [];
    const server = await ready((command) => {
      const payload = command['payload'] as Rpc;
      if (payload['action'] === 'lookup') {
        lookups.push(payload);
        return Promise.resolve({
          states: {
            'task-board/state': {
              state: {
                center: {
                  finishedTotal: 1,
                  tasks: [],
                  lastResult: {
                    requestId: payload['requestId'],
                    ok: true,
                    tasks: [{ id: 't2600', status: 'accepted', updatedAt: Date.now() + 1 }],
                  },
                },
              },
            },
          },
        });
      }
      // 确认时的状态回包：派活没记录（风走自己的路），任务中心只带未结束的件，没有这件。
      return Promise.resolve({
        states: {
          ...(EMPTY_SNAPSHOT['states'] as Rpc),
          'task-board/state': { state: { center: { finishedTotal: 1, tasks: [] }, tasks: [] } },
        },
      });
    });
    const { isError, value } = await call(server, { taskId: 't2600', title: '查资料', text: '查' });

    expect(isError).toBe(false);
    expect(value['status']).toBe('dispatched');
    expect((lookups[0]?.['input'] as Rpc)['taskIds']).toEqual(['t2600']);
  });

  it('单独取到的是发出之前就结束的旧件：不算送到，照旧报失败', async () => {
    const before = Date.now() - 60_000;
    const server = await ready((command) => {
      const payload = command['payload'] as Rpc;
      if (payload['action'] === 'lookup') {
        return Promise.resolve({
          states: {
            'task-board/state': {
              state: {
                center: {
                  finishedTotal: 1,
                  tasks: [],
                  lastResult: {
                    requestId: payload['requestId'],
                    ok: true,
                    tasks: [{ id: 't2601', status: 'accepted', updatedAt: before }],
                  },
                },
              },
            },
          },
        });
      }
      return Promise.resolve(EMPTY_SNAPSHOT);
    });
    const { isError, value } = await call(server, { taskId: 't2601', title: '查资料', text: '查' });
    expect(isError).toBe(true);
    expect(String(value['error'])).toContain('没留下任何记录');
  });

  it('不是写超时的错照旧报失败', async () => {
    const server = await ready(() => Promise.reject(new Error('风关了，管道断了')));
    const { isError, value } = await call(server, { title: '整理周报', text: '列出来' });

    expect(isError).toBe(true);
    expect(String(value['error'])).toContain('管道断了');
  });
});

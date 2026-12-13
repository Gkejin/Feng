import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';
import { createOfflineBridge } from '../../plugins/dispatch/mcp/offline.mjs';

type Rpc = Record<string, unknown>;

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function ready(sendCommand: (command: Rpc) => Promise<Rpc>) {
  const server = createMcpServer({ sendCommand });
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return server;
}

async function call(server: Awaited<ReturnType<typeof ready>>, name: string, args: Rpc = {}) {
  const reply = (await server.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as { result?: { content: { text: string }[]; isError: boolean }; error?: unknown };
  return {
    isError: reply.result?.isError === true,
    value: JSON.parse(reply.result!.content[0]!.text) as Rpc,
  };
}

async function query(server: Awaited<ReturnType<typeof ready>>, taskId: string) {
  return call(server, 'query_task', { taskId });
}

/**
 * 照 offline.mjs 的 createOfflineBridge 对「查任务中心」的回执造数据：
 * state.center = { tasks, paused, offline: true, pendingCount, pending: [摘要], lastResult }。
 * 摘要字段与 pendingSummary 一致：at / action / taskId / title / note。
 */
function offlineBridge(center: Rpc): (command: Rpc) => Promise<Rpc> {
  return () =>
    Promise.resolve({
      states: {
        'task-board/state': {
          state: {
            center: {
              tasks: [],
              paused: false,
              offline: true,
              pendingCount: 0,
              pending: [],
              ...center,
            },
          },
        },
      },
    });
}

describe('风没开时 query_task 也查得到', () => {
  it('刚发布、已记下还不在 tasks 里的：回风没开已记下，带上待补写摘要', async () => {
    const pending = {
      at: '2026-01-02T03:04:05.000Z',
      action: 'publish',
      taskId: 't388',
      title: '刚发布的活',
      note: '',
    };
    const server = await ready(offlineBridge({ pending: [pending] }));
    const { isError, value } = await query(server, 't388');
    expect(isError).toBe(false);
    expect(value).toMatchObject({
      offline: true,
      note: '风没开，已记下，风打开后补写',
      taskId: 't388',
      pending: [pending],
    });
  });

  it('改过的任务：tasks 里的旧状态照回，另附上还没补写的改动', async () => {
    const edit = {
      at: '2026-01-02T03:05:05.000Z',
      action: 'edit',
      taskId: 't-old',
      title: '',
      note: '改成新目标',
    };
    const server = await ready(
      offlineBridge({
        tasks: [
          {
            id: 't-old',
            title: '旧目标',
            status: 'submitted',
            version: 1,
            writeScope: [],
            attempt: 0,
          },
        ],
        pending: [edit],
      }),
    );
    const { isError, value } = await query(server, 't-old');
    expect(isError).toBe(false);
    expect(value).toMatchObject({
      task: { id: 't-old', status: 'submitted' },
      status: 'submitted',
      offline: true,
      note: '风没开，已记下，风打开后补写',
      pending: [edit],
    });
  });

  it('验收记下了还没补的，附在旧任务上', async () => {
    const accept = {
      at: '2026-01-02T03:07:05.000Z',
      action: 'accept',
      taskId: 't-old',
      title: '',
      note: '验收通过：改甲',
    };
    const server = await ready(
      offlineBridge({
        tasks: [{ id: 't-old', title: '旧目标', status: 'submitted', version: 1 }],
        pending: [accept],
      }),
    );
    const { isError, value } = await query(server, 't-old');
    expect(isError).toBe(false);
    expect(value).toMatchObject({ offline: true, pending: [accept] });
  });

  it('离线新发布的还没分到编号，按标题也认得出来', async () => {
    const publish = {
      at: '2026-01-02T03:08:05.000Z',
      action: 'publish',
      taskId: '',
      title: '刚发布的活',
      note: '',
    };
    const server = await ready(offlineBridge({ pending: [publish] }));
    const { isError, value } = await query(server, '刚发布的活');
    expect(isError).toBe(false);
    expect(value).toMatchObject({
      offline: true,
      note: '风没开，已记下，风打开后补写',
      pending: [publish],
    });
  });

  it('按请求编号也能认领待补写的一条', async () => {
    const pending = {
      at: '2026-01-02T03:06:05.000Z',
      action: 'accept',
      taskId: '',
      title: '',
      note: '验收通过',
      requestId: 'mcp-center-123-4',
    };
    const server = await ready(offlineBridge({ pending: [pending] }));
    const { isError, value } = await query(server, 'mcp-center-123-4');
    expect(isError).toBe(false);
    expect(value).toMatchObject({ offline: true, pending: [pending] });
  });

  it('pending 里也没有就照旧回查不到', async () => {
    const server = await ready(
      offlineBridge({ pending: [{ action: 'accept', taskId: 't-other' }] }),
    );
    const { isError, value } = await query(server, 't-missing');
    expect(isError).toBe(true);
    expect(value).toEqual({
      error: '任务中心没有 t-missing：核对编号，或先用 task_list 看现在有哪些任务',
    });
  });

  it('离线参数不合法被拒的：不记待写，查任务时待补数不涨', async () => {
    const root = mkdtempSync(join(tmpdir(), 'feng-offline-args-'));
    made.push(root);
    const bridge = createOfflineBridge(root);
    const server = await ready((command: Rpc) => bridge.sendCommand(command) as Promise<Rpc>);
    // task_edit 把 title 写在外层、没给 changes：离线也先拦下，不写待写。
    const rejected = await call(server, 'task_edit', {
      taskId: 't1',
      title: '外层字段',
      note: '改标题',
    });
    expect(rejected.isError).toBe(true);
    expect(String(rejected.value['error'])).toContain('changes');
    expect(rejected.value['queued']).toBeUndefined();
    const { isError, value } = await query(server, 't1');
    expect(isError).toBe(true);
    // 没记待写：查不到 t1，也没有待补条目可认领。
    expect(value).toEqual({
      error: '任务中心没有 t1：核对编号，或先用 task_list 看现在有哪些任务',
    });
  });

  it('风开着时 pending 不掺进来', async () => {
    const server = await ready(() =>
      Promise.resolve({
        states: {
          'task-board/state': {
            state: {
              center: {
                tasks: [{ id: 't-online', title: '在线的活', status: 'open' }],
                pending: [{ action: 'edit', taskId: 't-online', note: '不该出现' }],
              },
            },
          },
        },
      }),
    );
    const { isError, value } = await query(server, 't-online');
    expect(isError).toBe(false);
    expect(value['pending']).toBeUndefined();
    expect(value['note']).toBeUndefined();
  });
});

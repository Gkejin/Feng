// 覆盖：任务中心（MCP 管道回包形状）查已结束的件
import { describe, expect, it } from 'vitest';
import { TASK_MCP_PROTOCOL, serveTaskMcpConnection } from '@feng/contracts';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';

const NOW = 1_700_000_000_000;
type Rpc = Record<string, unknown>;

/** 一件任务的存档：状态机要用的字段给全，别的按默认。 */
function taskOf(id: string, status: string, extra: Rpc = {}): Rpc {
  return {
    id,
    parentId: '',
    title: `任务 ${id}`,
    goal: `做完 ${id}`,
    repoPath: '',
    writeScope: [],
    readOnly: false,
    steps: [`改 ${id}`],
    verify: '跑相关单测',
    stopWhen: '',
    notes: '',
    dependsOn: [],
    order: Number(id.replace('t', '')),
    pinnedMember: '',
    sessionPolicy: 'auto',
    taskType: '功能',
    version: 1,
    versionNote: '',
    attempt: 0,
    failures: [],
    claim: null,
    lastMemberId: '',
    lastSessionId: '',
    submission: null,
    review: null,
    stuckReason: '',
    cancelReason: '',
    createdAt: NOW,
    updatedAt: NOW,
    startedAt: null,
    finishedAt: null,
    segmentStartedAt: null,
    activeMs: 0,
    usage: {
      input: 0,
      contextSize: 0,
      cost: 0,
      currency: '',
      tokenReported: false,
      costReported: false,
      estimated: false,
    },
    status,
    ...extra,
  };
}

const serverUrl = new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href;
const { default: applyServer } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
};

/**
 * 起真的任务中心插件，再照基座那一头接命令：命令同步交给插件，回包带上最近一次状态快照。
 * 管道回包就是这个形状（{ plugins, states }，states 里是 task-board/state 整条事件）。
 */
function boardOf(tasks: Rpc[]): (command: unknown) => Promise<unknown> {
  const recentStates = new Map<string, unknown>();
  let handler: (payload: Rpc) => void = () => undefined;
  const ctx = {
    on(event: string, listener: (payload: Rpc) => void) {
      if (event === 'task-board/command') handler = listener;
      return () => undefined;
    },
    emit(event: string, payload: Rpc) {
      if (event === 'task-board/state') recentStates.set(event, payload);
    },
    effect(fn: () => (() => void) | void) {
      fn();
    },
    fs: () => undefined,
    'settings:service': { all: () => ({ values: {} }) },
    'task-center:store': {
      load: () => ({ meta: null, tasks, skipped: [] }),
      recentEvents: () => [],
      save: () => undefined,
    },
  };
  const resources = {
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: () => ({ dispose: () => undefined }),
    },
  };
  void applyServer(ctx, resources);
  return (command: unknown) => {
    const record = command as { event: string; payload: Rpc };
    handler(record.payload);
    return Promise.resolve({ plugins: [], states: Object.fromEntries(recentStates) });
  };
}

/**
 * 真的管道那一头：serveTaskMcpConnection 带着命令白名单，命令不合规矩当场回失败，
 * 到不了插件。MCP 发过来的每一行都在这里过一遍，和跑着的风一模一样。
 */
function pipeOf(sendCommand: (command: unknown) => Promise<unknown>, token: string) {
  const pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (e: Error) => void }
  >();
  const dataListeners: ((chunk: string) => void)[] = [];
  const socket = {
    destroyed: false,
    write(text: string) {
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue;
        const message = JSON.parse(line) as Rpc;
        const id = String(message['id']);
        const waiter = pending.get(id);
        if (waiter === undefined) continue;
        pending.delete(id);
        if (message['ok'] === true) waiter.resolve(message['result']);
        else {
          const error = message['error'];
          waiter.reject(new Error(typeof error === 'string' ? error : '管道回了失败'));
        }
      }
    },
    destroy() {
      socket.destroyed = true;
    },
    on(event: string, listener: (chunk: string) => void) {
      if (event === 'data') dataListeners.push(listener);
    },
  };
  serveTaskMcpConnection(socket, { sendCommand }, token);
  let sequence = 0;
  return (command: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      sequence += 1;
      const id = `pipe-${String(sequence)}`;
      pending.set(id, { resolve, reject });
      const line = `${JSON.stringify({
        protocol: TASK_MCP_PROTOCOL,
        token,
        id,
        command: { ...(command as Rpc), type: 'plugin:event' },
      })}\n`;
      for (const listener of dataListeners) listener(line);
    });
}

async function ready(sendCommand: (command: unknown) => Promise<unknown>) {
  const server = createMcpServer({ sendCommand, pushStream: false });
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't' } },
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return server;
}

async function call(server: Awaited<ReturnType<typeof ready>>, name: string, args: Rpc) {
  const reply = await server.handleMessage({
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  expect(reply).not.toBeNull();
  const result = reply!['result'] as { isError?: boolean; content: { text: string }[] };
  return { isError: result.isError === true, value: JSON.parse(result.content[0]!.text) as Rpc };
}

/** 三件已通过的（结束时刻新的在前）加一件在做的：广播里只会有在做的这件。 */
function board() {
  const tasks = [
    taskOf('t1946', 'accepted', { finishedAt: NOW + 900, updatedAt: NOW + 900 }),
    taskOf('t1950', 'accepted', { finishedAt: NOW + 500, updatedAt: NOW + 500 }),
    taskOf('t1951', 'cancelled', { finishedAt: NOW + 100, updatedAt: NOW + 100 }),
    taskOf('t9000', 'open', { updatedAt: NOW + 1_000 }),
  ];
  const base = boardOf(tasks);
  return { tasks, sendCommand: pipeOf(base, '令牌') };
}

describe('照管道回包查已结束的件', () => {
  it('task_list 按通过筛列出已结束的件，回执经管道拿得到', async () => {
    const fake = board();
    const server = await ready(fake.sendCommand);
    const list = await call(server, 'task_list', { status: 'accepted', limit: 2 });
    expect(list.isError).toBe(false);
    expect(list.value['tasks']).toMatchObject([{ id: 't1946' }, { id: 't1950' }]);
    expect(list.value['total']).toBe(2);
    expect(list.value['hasMore']).toBe(false);
    // 管道没把这条命令当成越界动作拒掉：回包里有件，不是「没取到」。
    expect(list.value['error']).toBeUndefined();
  });

  it('query_task 查一件已通过的，回执经管道拿得到', async () => {
    const fake = board();
    const server = await ready(fake.sendCommand);
    const card = await call(server, 'query_task', { taskId: 't1946' });
    expect(card.isError).toBe(false);
    expect(card.value['task']).toMatchObject({ id: 't1946', status: 'accepted' });
  });

  it('整张板（不带状态）也拿得到已结束的件，不只是未结束的那几件', async () => {
    const fake = board();
    const server = await ready(fake.sendCommand);
    const list = await call(server, 'task_list', { limit: 10 });
    expect(list.isError).toBe(false);
    const ids = (list.value['tasks'] as { id: string }[]).map((task) => task.id);
    expect(ids).toContain('t1946');
    expect(ids).toContain('t9000');
  });
});

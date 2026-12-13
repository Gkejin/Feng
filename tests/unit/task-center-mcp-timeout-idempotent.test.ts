import { describe, expect, it, vi } from 'vitest';
import { TASK_MCP_PROTOCOL, serveTaskMcpConnection } from '@feng/contracts';
import { createMcpServer, isWriteCenterTool } from '../../plugins/dispatch/mcp/core.mjs';

const serverUrl = new URL('../../plugins/dispatch/mcp/server.mjs', import.meta.url).href;
const { isWriteCenterCommand, timeoutError } = (await import(serverUrl)) as unknown as {
  isWriteCenterCommand: (command: Record<string, unknown>) => boolean;
  timeoutError: (
    command: Record<string, unknown>,
    ms: number,
  ) => Error & { requestId?: string; writeTimeout?: boolean };
};
const boardUrl = new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href;
const { default: applyBoard } = (await import(boardUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
};

type Rpc = Record<string, unknown>;

function centerCommand(action: string, requestId: string, input: Rpc = {}): Rpc {
  return {
    pluginId: 'task-board',
    event: 'task-board/command',
    payload: {
      op: 'center',
      action,
      requestId,
      actor: { role: 'scheduler', memberId: 'main-brain' },
      input,
    },
  };
}

/** 真任务中心插件 + 真管道网关：命令过白名单，回包走状态里的 results 槽，和跑着的风同路。 */
function realBoard(tasks: Rpc[], store: Rpc = {}) {
  const recentStates = new Map<string, Rpc>();
  let handler: (payload: Rpc) => void = () => undefined;
  const saved = tasks.map((task) => ({ ...task }));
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
      load: () => ({ meta: null, tasks: saved, skipped: [] }),
      recentEvents: () => [],
      save: (next: Rpc[]) => {
        saved.length = 0;
        saved.push(...next);
      },
      ...store,
    },
  };
  void applyBoard(ctx, {
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: () => ({ dispose: () => undefined }),
    },
  });
  const sendCommand = (command: unknown) => {
    const record = command as { payload: Rpc };
    handler(record.payload);
    return Promise.resolve({ plugins: [], states: Object.fromEntries(recentStates) });
  };
  const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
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
          const err = message['error'];
          waiter.reject(new Error(typeof err === 'string' ? err : '管道回了失败'));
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
  serveTaskMcpConnection(socket, { sendCommand }, '令牌');
  let sequence = 0;
  const pipeSend = (command: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      sequence += 1;
      const id = `pipe-${String(sequence)}`;
      pending.set(id, { resolve, reject });
      const line = `${JSON.stringify({
        protocol: TASK_MCP_PROTOCOL,
        token: '令牌',
        id,
        command: { ...(command as Rpc), type: 'plugin:event' },
      })}\n`;
      for (const listener of dataListeners) listener(line);
    });
  return {
    pipeSend,
    tasks: saved,
    /** 一份回执快照：认自己那次的 result。 */
    resultOf(reply: unknown, requestId: string) {
      const board = (reply as Rpc)['states'] as Rpc;
      const center = ((board['task-board/state'] as Rpc)['state'] as Rpc)['center'] as Rpc;
      const slots = center['results'] as Rpc;
      return slots?.[requestId] as Rpc;
    },
  };
}

async function ready(sendCommand: (command: unknown) => Promise<unknown>) {
  const server = createMcpServer({ sendCommand, pushStream: false });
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
  const reply = await server.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  const result = reply!['result'] as { isError?: boolean; content: { text: string }[] };
  return { isError: result.isError === true, value: JSON.parse(result.content[0]!.text) as Rpc };
}

describe('任务中心 MCP 超时与请求号幂等', () => {
  it('写命令管道超时回「可能已经生效」带请求号，只读命令还照旧报超时', () => {
    const write = centerCommand('publish', 'mcp-center-1', { title: '发卡' });
    expect(isWriteCenterCommand(write)).toBe(true);
    const error = timeoutError(write, 30000);
    expect(error.message).toContain('命令已送出、基座还没回话，可能已经生效');
    expect(error.requestId).toBe('mcp-center-1');
    expect(error.writeTimeout).toBe(true);

    const read = { type: 'plugin:event', pluginId: 'task-board', payload: { op: 'state' } };
    expect(isWriteCenterCommand(read)).toBe(false);
    expect(timeoutError(read, 30000).message).toBe('任务中心管道超时（等了 30 秒）');
    expect(timeoutError({ type: 'knowledge', op: 'search' }, 120000).message).toContain(
      'knowledge',
    );
  });

  it('写命令超时后 MCP 回包带请求号和「可能已生效」，不报成失败', async () => {
    const down = vi.fn(() =>
      Promise.reject(timeoutError(centerCommand('publish', 'mcp-center-timeout'), 30000)),
    );
    const server = await ready(down);
    const reply = await call(server, 'task_publish', {
      title: '新卡',
      goal: '做完',
      steps: ['做'],
      verify: '过',
      writeScope: ['src/a.ts'],
      taskType: '开发',
      idempotencyKey: 'mcp-center-timeout',
    });
    expect(down).toHaveBeenCalledTimes(1);
    expect(reply.isError).toBe(false);
    expect(reply.value).toMatchObject({ commandSent: true, requestId: 'mcp-center-timeout' });
    expect(String(reply.value['note'])).toContain('可能已经生效');
    expect(String(reply.value['note'])).toContain('requestId');
  });

  it('照超时文案带 requestId 重试不被参数校验拒掉，并按同一个号认同一笔', async () => {
    const down = vi.fn(() =>
      Promise.reject(timeoutError(centerCommand('publish', 'mcp-center-alias'), 30000)),
    );
    const server = await ready(down);
    const reply = await call(server, 'task_publish', {
      title: '新卡',
      goal: '做完',
      steps: ['做'],
      verify: '过',
      writeScope: ['src/a.ts'],
      taskType: '开发',
      requestId: 'mcp-center-alias',
    });
    expect(down).toHaveBeenCalledTimes(1);
    expect(reply.isError).toBe(false);
    expect(reply.value).toMatchObject({ commandSent: true, requestId: 'mcp-center-alias' });
  });

  it('写工具名单和服务端的幂等动作对齐：提意见、批准都在里面', () => {
    for (const name of [
      'task_publish',
      'task_edit',
      'task_accept',
      'task_reject',
      'task_reassign',
      'task_cancel',
      'task_start',
      'task_propose',
      'task_approve',
    ]) {
      expect(isWriteCenterTool(name)).toBe(true);
    }
    for (const name of ['query_task', 'task_list', 'task_wait', 'task_pause']) {
      expect(isWriteCenterTool(name)).toBe(false);
    }
  });

  it('同一请求号发两次只生效一次：第二次回第一次的结果，库和版本都不变', async () => {
    const board = realBoard([]);
    const input = {
      title: '只发一次',
      goal: '做完',
      steps: ['做'],
      verify: '过',
      writeScope: ['src/a.ts'],
      taskType: '开发',
    };
    const first = await board.pipeSend(centerCommand('publish', 'r-idem-1', input));
    const got = board.resultOf(first, 'r-idem-1');
    expect(got).toMatchObject({ requestId: 'r-idem-1', ok: true });
    const created = got['task'] as Rpc;
    expect(typeof created['id']).toBe('string');
    expect(board.tasks).toHaveLength(1);

    const second = await board.pipeSend(centerCommand('publish', 'r-idem-1', input));
    const repeat = board.resultOf(second, 'r-idem-1');
    expect(repeat).toEqual(got);
    expect(board.tasks).toHaveLength(1);
    expect(board.tasks[0]!['version']).toBe(created['version']);
  });

  it('改任务重发同一请求号版本不跳：第二次回第一次那份', async () => {
    const task: Rpc = {
      id: 't1',
      parentId: '',
      title: '原卡',
      goal: '做',
      repoPath: '',
      writeScope: [],
      readOnly: false,
      steps: ['做'],
      verify: '过',
      stopWhen: '',
      notes: '',
      dependsOn: [],
      order: 1,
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
      createdAt: 1,
      updatedAt: 1,
      startedAt: null,
      finishedAt: null,
      segmentStartedAt: null,
      activeMs: 0,
      usage: {},
      status: 'open',
    };
    const board = realBoard([task]);
    const editCmd = (id: string) =>
      centerCommand('edit', id, {
        taskId: 't1',
        changes: {
          title: '改过的卡',
          steps: ['做'],
          verify: '过',
          writeScope: ['src/a.ts'],
          readOnly: false,
        },
        note: '改标题',
      });
    const first = await board.pipeSend(editCmd('r-edit-1'));
    const result = board.resultOf(first, 'r-edit-1');
    expect(result).toMatchObject({ requestId: 'r-edit-1', ok: true });
    const second = await board.pipeSend(editCmd('r-edit-1'));
    expect(board.resultOf(second, 'r-edit-1')).toEqual(result);
    expect(board.tasks).toHaveLength(1);
    expect(board.tasks[0]!['version']).toBe(2);
  });

  it('按请求号查得到结果：query_task 带 requestId 命中刚写过的那笔', async () => {
    const board = realBoard([]);
    const write = await board.pipeSend(
      centerCommand('publish', 'r-lookup-1', {
        title: '查得到',
        goal: '做完',
        steps: ['做'],
        verify: '过',
        writeScope: ['src/a.ts'],
        taskType: '开发',
      }),
    );
    const created = board.resultOf(write, 'r-lookup-1')['task'] as Rpc;

    const server = await ready(board.pipeSend);
    const hit = await call(server, 'query_task', { requestId: 'r-lookup-1' });
    expect(hit.isError).toBe(false);
    expect(hit.value).toMatchObject({ requestId: 'r-lookup-1', found: true });
    const result = hit.value['result'] as Rpc;
    expect(result).toMatchObject({ requestId: 'r-lookup-1', ok: true });
    expect((result['task'] as Rpc)['id']).toBe(created['id']);

    const miss = await call(server, 'query_task', { requestId: 'r-not-exist' });
    expect(miss.isError).toBe(true);
    expect(miss.value).toMatchObject({ requestId: 'r-not-exist', found: false });
    expect(board.tasks).toHaveLength(1);
  });
});

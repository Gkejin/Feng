import { describe, expect, it } from 'vitest';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';

type Rpc = Record<string, unknown>;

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
  })) as {
    result?: { content: { text: string }[]; isError: boolean };
    error?: unknown;
  };
  return {
    isError: reply.result?.isError === true,
    value: JSON.parse(reply.result!.content[0]!.text) as Rpc,
  };
}

/**
 * 假管道照着真服务端的样子模拟并发顶掉：
 * lastResult 是单例，每条命令一到就把自己的结果盖上去；回包又带的是「盖完之后」的单例。
 * 并发发了三条时，先到的命令认领到的往往是后一条顶上的回执。
 * core.mjs 把命令按到达顺序排队后，每条命令回包时单例还是它自己的，各拿各的。
 */
function contentionBridge() {
  let lastResult: Rpc | null = null;
  const sent: Rpc[] = [];
  return {
    sent,
    sendCommand: (command: Rpc) => {
      sent.push(command);
      const payload = (command['payload'] ?? {}) as Rpc;
      const input = (payload['input'] ?? {}) as Rpc;
      const taskId = typeof input['taskId'] === 'string' ? input['taskId'] : '';
      lastResult = {
        requestId: String(payload['requestId']),
        action: String(payload['action']),
        ok: true,
        error: '',
        task: { id: taskId, title: '并发件', status: 'claimed', version: 1 },
      };
      return Promise.resolve().then(() => ({
        states: {
          'task-board/state': { state: { center: { tasks: [], paused: false, lastResult } } },
        },
      }));
    },
  };
}

describe('任务中心并发调用：回执按 requestId 各回各的', () => {
  it('三个工具同时调用，各自拿到自己的回执，不丢、不误报没开', async () => {
    const fake = contentionBridge();
    const server = await ready(fake.sendCommand);
    const [a, b, c] = await Promise.all([
      call(server, 'task_accept', { taskId: 't-a', note: '甲通过' }),
      call(server, 'task_cancel', { taskId: 't-b', reason: '乙作废' }),
      call(server, 'task_reject', { taskId: 't-c', reason: '丙退回' }),
    ]);
    expect(fake.sent.length).toBe(3);
    expect(a.isError).toBe(false);
    expect(b.isError).toBe(false);
    expect(c.isError).toBe(false);
    // 各回各的：accept 拿到 t-a、cancel 拿到 t-b、reject 拿到 t-c，不互相串。
    expect(a.value).toMatchObject({ ok: true, task: { id: 't-a' } });
    expect(b.value).toMatchObject({ ok: true, task: { id: 't-b' } });
    expect(c.value).toMatchObject({ ok: true, task: { id: 't-c' } });
    // 没有「没等到回执」这类误报，也没有把成功当成失败。
    for (const reply of [a, b, c]) {
      expect(reply.value['error']).toBeUndefined();
    }
  });

  it('并发里有一条失败：失败那条拿到自己的原因，其余照常拿自己的成功', async () => {
    let lastResult: Rpc | null = null;
    const sendCommand = (command: Rpc) => {
      const payload = (command['payload'] ?? {}) as Rpc;
      const input = (payload['input'] ?? {}) as Rpc;
      const taskId = typeof input['taskId'] === 'string' ? input['taskId'] : '';
      const fail = taskId === 't-b';
      lastResult = {
        requestId: String(payload['requestId']),
        action: String(payload['action']),
        ok: !fail,
        error: fail ? 't-b 这件已经验过了，不能再作废' : '',
        ...(fail ? {} : { task: { id: taskId, title: '并发件', status: 'claimed', version: 1 } }),
      };
      return Promise.resolve().then(() => ({
        states: {
          'task-board/state': { state: { center: { tasks: [], paused: false, lastResult } } },
        },
      }));
    };
    const server = await ready(sendCommand);
    const [a, b, c] = await Promise.all([
      call(server, 'task_accept', { taskId: 't-a' }),
      call(server, 'task_cancel', { taskId: 't-b', reason: '乙作废' }),
      call(server, 'task_reject', { taskId: 't-c', reason: '丙退回' }),
    ]);
    expect(a.isError).toBe(false);
    expect(c.isError).toBe(false);
    expect(b.isError).toBe(true);
    expect(a.value).toMatchObject({ ok: true, task: { id: 't-a' } });
    expect(c.value).toMatchObject({ ok: true, task: { id: 't-c' } });
    expect(b.value).toMatchObject({ ok: false, error: 't-b 这件已经验过了，不能再作废' });
  });
});

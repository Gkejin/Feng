import { describe, expect, it } from 'vitest';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';

/**
 * dispatch_task 超时：命令已经送进基座，会话可能已经起来了，不能报成失败让调用方盲重发
 * （重发会多起一条会话）。回包要说清「没确认」、带上任务号和请求号，并让同一个请求号
 * 重试时还是同一件（t2197 复审）。
 */
type Rpc = Record<string, unknown>;

const EMPTY_SNAPSHOT: Rpc = {
  states: {
    'dispatch/state': { state: { dispatchFailures: [], dispatchRecords: [], deferredTaskIds: [] } },
  },
};

async function ready(sendCommand: (command: Rpc) => Promise<unknown>) {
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
  it('超时回「没确认」带任务号和请求号，不报成失败', async () => {
    const server = await ready(() => Promise.reject(writeTimeout()));
    const { isError, value } = await call(server, { title: '整理周报', text: '列出来' });

    expect(isError).toBe(false);
    expect(value['status']).toBe('unconfirmed');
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
    expect(sent).toHaveLength(2);
    for (const command of sent) {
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

  it('不是写超时的错照旧报失败', async () => {
    const server = await ready(() => Promise.reject(new Error('风关了，管道断了')));
    const { isError, value } = await call(server, { title: '整理周报', text: '列出来' });

    expect(isError).toBe(true);
    expect(String(value['error'])).toContain('管道断了');
  });
});

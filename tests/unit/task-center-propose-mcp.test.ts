import { describe, expect, it } from 'vitest';
import { createMcpServer, EXECUTOR_TOOL_NAMES } from '../../plugins/dispatch/mcp/core.mjs';

type Rpc = Record<string, unknown>;

async function ready(options: Rpc) {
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

async function listed(server: Awaited<ReturnType<typeof ready>>): Promise<string[]> {
  const result = (await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' })) as {
    result: { tools: { name: string }[] };
  };
  return result.result.tools.map((tool) => tool.name);
}

async function call(server: Awaited<ReturnType<typeof ready>>, name: string, args: Rpc = {}) {
  return (await server.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as { result?: { content: { text: string }[]; isError: boolean }; error?: unknown };
}

function bridge() {
  const sent: Rpc[] = [];
  return {
    sent,
    sendCommand: (command: Rpc) => {
      sent.push(command);
      const payload = command['payload'] as Rpc;
      return Promise.resolve({
        plugins: [],
        states: {
          'task-board/state': {
            state: {
              center: {
                tasks: [],
                lastResult: {
                  requestId: payload['requestId'],
                  action: payload['action'],
                  ok: true,
                  error: '',
                },
              },
            },
          },
        },
      });
    },
  };
}

describe('任务中心：成员提出方案的 MCP 工具', () => {
  it('成员调 task_propose：发出 propose，actor 是成员', async () => {
    const fake = bridge();
    const server = await ready({
      sendCommand: fake.sendCommand,
      role: 'executor',
      memberId: 'feng',
    });
    const reply = await call(server, 'task_propose', { title: '补单测', goal: '补齐' });
    expect(reply.result?.isError).toBe(false);
    expect(fake.sent[0]).toMatchObject({
      pluginId: 'task-board',
      payload: {
        op: 'center',
        action: 'propose',
        actor: { role: 'member', memberId: 'feng' },
        input: { title: '补单测', goal: '补齐' },
      },
    });
  });

  it('调度调 task_approve：发出 approveProposal', async () => {
    const fake = bridge();
    const server = await ready({ sendCommand: fake.sendCommand });
    const reply = await call(server, 'task_approve', { taskId: 't1' });
    expect(reply.result?.isError).toBe(false);
    expect(fake.sent[0]).toMatchObject({
      payload: {
        op: 'center',
        action: 'approveProposal',
        actor: { role: 'scheduler' },
        input: { taskId: 't1' },
      },
    });
  });

  it('成员工具列表有 task_propose、没有 task_approve；成员调 task_approve 是未知工具', async () => {
    const send = () => Promise.resolve({});
    const server = await ready({ sendCommand: send, role: 'executor', memberId: 'feng' });
    const names = await listed(server);
    expect(names).toEqual([...EXECUTOR_TOOL_NAMES]);
    expect(names).toContain('task_propose');
    expect(names).not.toContain('task_approve');
    const reply = await call(server, 'task_approve', { taskId: 't1' });
    const messagePrefix: unknown = expect.stringMatching(/^未知工具：task_approve/);
    expect(reply.error).toMatchObject({ message: messagePrefix });
    const scheduler = await listed(await ready({ sendCommand: send }));
    expect(scheduler).toContain('task_approve');
    expect(scheduler).not.toContain('task_propose');
  });
});

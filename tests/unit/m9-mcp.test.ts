import { describe, expect, it, vi } from 'vitest';

type Rpc = Record<string, unknown>;

const corePromise = import('../../plugins/dispatch/mcp/core.mjs');

async function loadCore() {
  return await corePromise;
}

async function rpc(server: { handleMessage(message: Rpc): Promise<Rpc | null> }, message: Rpc) {
  return await server.handleMessage(message);
}

describe('M9 MCP 最小服务', () => {
  it('按 2025-06-18 规范握手，只声明 tools 能力', async () => {
    const { createMcpServer, SUPPORTED_PROTOCOL_VERSION } = await loadCore();
    const server = createMcpServer({ sendCommand: vi.fn() });
    expect(
      await rpc(server, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: SUPPORTED_PROTOCOL_VERSION, capabilities: {}, clientInfo: {} },
      }),
    ).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: SUPPORTED_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
      },
    });
    expect(await rpc(server, { jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
  });

  it('tools/list 给出派活、查任务、发群消息，加上任务中心的调度工具', async () => {
    const { createMcpServer, TOOL_NAMES } = await loadCore();
    const server = createMcpServer({ sendCommand: vi.fn() });
    await rpc(server, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    await rpc(server, { jsonrpc: '2.0', method: 'notifications/initialized' });
    const result = await rpc(server, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(
      (result?.['result'] as { tools: readonly { name: string }[] }).tools.map((tool) => tool.name),
    ).toEqual([...TOOL_NAMES]);
  });

  it('派活工具把 memberId 补成任务板负责成员，查任务保留 taskId', async () => {
    const { createMcpServer } = await loadCore();
    const commands: Rpc[] = [];
    const server = createMcpServer({
      sendCommand: (command: Rpc) => {
        commands.push(command);
        return Promise.resolve({ ok: true });
      },
    });
    await rpc(server, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    await rpc(server, { jsonrpc: '2.0', method: 'notifications/initialized' });
    await rpc(server, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'dispatch_task',
        arguments: {
          taskId: 'mcp-unit-a',
          title: '甲任务',
          text: '中文说明',
          memberId: 'fake-member-a',
        },
      },
    });
    await rpc(server, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'query_task', arguments: { taskId: 'mcp-unit-a' } },
    });
    expect(commands[0]).toMatchObject({
      pluginId: 'dispatch',
      event: 'dispatch/command',
      payload: { op: 'dispatch', memberId: 'fake-member-a', memberIds: ['fake-member-a'] },
    });
    expect(commands[1]).toMatchObject({
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: { op: 'state', taskId: 'mcp-unit-a' },
    });
  });

  it('tools/call 把三个工具映射到应用侧插件命令，并把结果放入 content', async () => {
    const { createMcpServer } = await loadCore();
    const commands: Rpc[] = [];
    const server = createMcpServer({
      sendCommand: (command: Rpc) => {
        commands.push(command);
        return Promise.resolve({ ok: true });
      },
    });
    await rpc(server, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    await rpc(server, { jsonrpc: '2.0', method: 'notifications/initialized' });
    await rpc(server, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'dispatch_task', arguments: { title: '写报告', text: '中文说明' } },
    });
    await rpc(server, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'query_task', arguments: { taskId: 't-1' } },
    });
    await rpc(server, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'send_group_message',
        arguments: { sessionId: 's-1', text: '进度已更新' },
      },
    });
    expect(commands.map((command) => command['event'])).toEqual([
      'dispatch/command',
      'task-board/command',
      'groups/command',
    ]);
    expect(commands[0]).toMatchObject({
      pluginId: 'dispatch',
      payload: { op: 'dispatch', title: '写报告' },
    });
    expect(commands[2]).toMatchObject({ pluginId: 'groups', payload: { op: 'message' } });
  });

  it('未知工具给 -32602，工具执行失败按工具结果 isError 返回', async () => {
    const { createMcpServer } = await loadCore();
    const server = createMcpServer({
      sendCommand: () => Promise.reject(new Error('口吻检查没过')),
    });
    await rpc(server, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    await rpc(server, { jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(
      await rpc(server, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'unknown', arguments: {} },
      }),
    ).toMatchObject({ error: { code: -32602 } });
    expect(
      await rpc(server, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'query_task', arguments: {} },
      }),
    ).toMatchObject({ result: { isError: true, content: [{ type: 'text' }] } });
  });
  it('派活和查任务只回自己那件的结果，不回整份插件快照', async () => {
    const { createMcpServer } = await loadCore();
    const states = {
      'dispatch/state': {
        state: {
          dispatchRecords: [{ taskId: 'a', memberId: 'feng' }],
          dispatchFailures: [{ taskId: 'b', memberId: 'x', reasons: ['规则拦下'] }],
          deferredTaskIds: ['c'],
        },
      },
      'task-board/state': {
        state: {
          tasks: [
            { id: 'a', title: '甲' },
            { id: 'z', title: '乙' },
          ],
          decisions: [],
          usageByGroup: [],
        },
      },
      'groups/state': { state: { groups: [] } },
    };
    const server = createMcpServer({ sendCommand: () => Promise.resolve({ states }) });
    await rpc(server, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    await rpc(server, { jsonrpc: '2.0', method: 'notifications/initialized' });
    const call = async (name: string, args: Rpc) => {
      const reply = (await rpc(server, {
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: { name, arguments: args },
      })) as {
        result: { isError: boolean; content: { text: string }[] };
      };
      return {
        isError: reply.result.isError,
        value: JSON.parse(reply.result.content[0]!.text) as Rpc,
      };
    };
    expect(await call('dispatch_task', { taskId: 'a', title: 't', text: 'x' })).toMatchObject({
      isError: false,
      value: { status: 'dispatched' },
    });
    expect(await call('dispatch_task', { taskId: 'b', title: 't', text: 'x' })).toMatchObject({
      isError: true,
      value: { status: 'failed' },
    });
    expect(await call('dispatch_task', { taskId: 'c', title: 't', text: 'x' })).toMatchObject({
      isError: false,
      value: { status: 'queued' },
    });
    const one = await call('query_task', { taskId: 'a' });
    expect(one.value).toEqual({ tasks: [{ id: 'a', title: '甲' }], decisions: [] });
    expect(JSON.stringify(one.value)).not.toContain('groups/state');
    expect(await call('query_task', { taskId: 'none' })).toMatchObject({ isError: true });
  });
});

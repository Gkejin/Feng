import { describe, expect, it } from 'vitest';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

type Rpc = Record<string, unknown>;

function isRecord(value: unknown): value is Rpc {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

describe('派活带上派活方会话', () => {
  it('带 conversationId 起的 MCP 调 dispatch_task：命令里有 requesterConversationId，派活插件记在派活记录里', async () => {
    // 1) MCP 侧：用 conversationId 起服务，调 dispatch_task，看发出的命令。
    const sent: Rpc[] = [];
    const server = createMcpServer({
      sendCommand: (command: Rpc) => {
        sent.push(command);
        return Promise.resolve({
          plugins: [],
          states: {
            'dispatch/state': {
              state: {
                dispatchRecords: [],
                dispatchFailures: [],
                deferredTaskIds: [],
              },
            },
          },
        });
      },
      conversationId: 'conv-dispatcher-1',
    });
    await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
    await server.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'dispatch_task',
        arguments: {
          title: '改甲',
          text: '把甲改一下',
          taskId: 't-requester',
          memberId: 'feng',
        },
      },
    });
    expect(sent.length).toBe(1);
    expect(sent[0]).toMatchObject({
      pluginId: 'dispatch',
      event: 'dispatch/command',
      payload: {
        op: 'dispatch',
        taskId: 't-requester',
        requesterConversationId: 'conv-dispatcher-1',
      },
    });

    // 2) 派活插件侧：把这条命令喂给派活插件，看派活记录里原样存下来了。
    const listeners = new Map<string, ((payload: Rpc) => void | Promise<void>)[]>();
    const events: { event: string; payload: Rpc }[] = [];
    const ctx: Rpc = {
      emit(event: string, payload: Rpc): void {
        events.push({ event, payload });
        for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
      },
      on(event: string, handler: (payload: Rpc) => void | Promise<void>): () => void {
        const current = [...(listeners.get(event) ?? []), handler];
        listeners.set(event, current);
        return () => {
          listeners.set(
            event,
            current.filter((item) => item !== handler),
          );
        };
      },
      effect(run: () => (() => void) | void): () => void {
        run();
        return () => undefined;
      },
      'settings:service': { all: () => ({ values: {} }) },
      'dispatch-rules:service': {
        plan: () => ({
          memberId: 'feng',
          model: '',
          effort: '',
          allowSameVendorSubSessions: false,
          queued: false,
          ruleId: 'test-rule',
          reasons: [],
        }),
      },
    };
    const resources = {
      dataDir: '/data/dispatch',
      pluginDir: '/plugins/dispatch',
      timer: { setInterval: () => ({ dispose: () => undefined }) },
    };
    await applyDispatch(ctx, resources);
    const commandPayload = isRecord(sent[0]!['payload']) ? sent[0]!['payload'] : {};
    for (const handler of [...(listeners.get('dispatch/command') ?? [])]) {
      await handler(commandPayload);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const states = events.filter((item) => item.event === 'dispatch/state');
    const last = states.at(-1);
    const state = isRecord(last?.payload['state']) ? (last!.payload['state'] as Rpc) : {};
    const records = Array.isArray(state['dispatchRecords'])
      ? (state['dispatchRecords'] as Rpc[])
      : [];
    expect(records.length).toBeGreaterThan(0);
    expect(records[0]!['requesterConversationId']).toBe('conv-dispatcher-1');
  });
});

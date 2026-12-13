/**
 * 管家就是用风：管家群里的风经 MCP 调管家的工具。只读的当场给结果；改设置的确认卡进审批队列，
 * 你批了才写入，不批就作废，两种都在管家群里说一声。
 */
import { describe, expect, it } from 'vitest';
import { createButlerRuntime } from '../../plugins/butler/server/index.mjs';
import {
  BUTLER_TOOL_NAMES,
  createMcpServer,
  toolNamesFor,
} from '../../plugins/dispatch/mcp/core.mjs';

type Payload = Record<string, unknown>;

function harness(initial: Record<string, unknown> = { theme: 'light' }) {
  const values: Record<string, unknown> = { ...initial };
  const emitted: { event: string; payload: Payload }[] = [];
  const settings = {
    get: (key: string) => values[key],
    set: (key: string, value: unknown) => {
      values[key] = value;
      return { applied: true };
    },
  };
  const listeners = new Map<string, ((payload: unknown) => void)[]>();
  const ctx = {
    'settings:service': settings,
    emit: (event: string, payload: Payload) => emitted.push({ event, payload }),
    on: (event: string, listener: (payload: unknown) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return () =>
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((item) => item !== listener),
        );
    },
  };
  const runtime = createButlerRuntime(ctx, {});
  const fire = (event: string, payload: Payload) => {
    for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
  };
  const results = () => {
    const last = emitted.filter((item) => item.event === 'butler/state').at(-1);
    return ((last?.payload['state'] as Payload | undefined)?.['toolResults'] ?? []) as Payload[];
  };
  const call = async (tool: string, params: Payload, requestId: string) => {
    await runtime.handleCommand({
      op: 'tool',
      tool,
      params,
      requestId,
      sessionId: 's-butler-feng',
      conversationId: 'c-butler',
    });
    return results().find((item) => item['requestId'] === requestId);
  };
  return { runtime, values, emitted, call, fire };
}

/** 群里报告某段会话属于哪个群；没报告就等于查不到。 */
function announceSessions(h: ReturnType<typeof harness>, sessions: Payload[]) {
  h.fire('groups/state', {
    type: 'groups/state',
    pluginId: 'groups',
    state: { sessions },
  });
}

describe('管家群里的风调管家的工具', () => {
  it('读设置当场给结果', async () => {
    const { call } = harness();
    const result = await call('BUTLER-004', { key: 'theme' }, 'r1');
    expect(result).toMatchObject({ requestId: 'r1', ok: true });
    expect(String(result?.['text'])).toContain('light');
  });

  it('改设置：确认卡进审批队列挂在管家群那段会话里；批了才写入，并在管家群说一声', async () => {
    const h = harness();
    announceSessions(h, [{ id: 'c-butler', groupId: 'group-butler' }]);
    const { call, values, emitted, runtime } = h;
    const result = await call('BUTLER-005', { key: 'theme', value: 'dark' }, 'r2');
    expect(result).toMatchObject({ ok: true });
    expect(String(result?.['text'])).toContain('等用户批');
    expect(values['theme']).toBe('light');
    const enqueue = emitted.find((item) => item.event === 'approvals/command');
    expect(enqueue?.payload).toMatchObject({
      op: 'enqueue',
      sessionId: 's-butler-feng',
      card: { category: 'butler-fix', conversationId: 'c-butler', reversible: true, merge: false },
    });
    const card = enqueue?.payload['card'] as Payload;

    // 卡还没定，下一件改动先不收。
    expect(await call('BUTLER-005', { key: 'theme', value: 'paper' }, 'r3')).toMatchObject({
      ok: false,
    });

    await runtime.onDecision({ approvalId: card['approvalId'], allowed: true });
    expect(values['theme']).toBe('dark');
    const said = emitted.filter((item) => item.event === 'groups/command').at(-1)?.payload;
    expect(said).toMatchObject({ op: 'message', sessionId: 'c-butler', memberId: 'app' });
    expect(String(said?.['text'])).toContain('已按你的确认改好');
  });

  it('不批就作废，设置不动；别人的审批决定不理', async () => {
    const h = harness();
    announceSessions(h, [{ id: 'c-butler', groupId: 'group-butler' }]);
    const { call, values, emitted, runtime } = h;
    await call('BUTLER-005', { key: 'theme', value: 'dark' }, 'r4');
    const card = emitted.find((item) => item.event === 'approvals/command')?.payload[
      'card'
    ] as Payload;
    await runtime.onDecision({ approvalId: 'acp-别人的卡', allowed: true });
    expect(runtime.state.pendingConfirmation).not.toBeNull();
    await runtime.onDecision({ approvalId: card['approvalId'], allowed: false });
    expect(values['theme']).toBe('light');
    expect(runtime.state.pendingConfirmation).toBeNull();
    expect(
      String(emitted.filter((item) => item.event === 'groups/command').at(-1)?.payload['text']),
    ).toContain('你没批');
  });

  it('没有的工具直说', async () => {
    const { call } = harness();
    expect(await call('BUTLER-999', {}, 'r5')).toMatchObject({ ok: false });
  });
});

describe('任务那条线上的管家工具', () => {
  async function ready(options: Payload) {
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

  it('只有管家群里的风看得到', () => {
    expect(toolNamesFor('scheduler')).not.toContain('butler_read_logs');
    expect(toolNamesFor('scheduler', { butler: true })).toEqual(
      expect.arrayContaining([...BUTLER_TOOL_NAMES]),
    );
  });

  it('调用发给管家插件，按请求编号认领结果；第一次没回就再问几次', async () => {
    const sent: Payload[] = [];
    let answered = false;
    const server = await ready({
      butler: true,
      sessionId: 's1',
      conversationId: 'c1',
      sendCommand: (command: Payload) => {
        sent.push(command);
        const payload = command['payload'] as Payload;
        if (payload['op'] === 'tool') {
          const requestId = String(payload['requestId']);
          // 第一次回状态时结果还没出来，第二轮才有。
          setTimeout(() => {
            answered = true;
          }, 50);
          sent.push({ requestId });
          return Promise.resolve({ states: {} });
        }
        const requestId = String(sent.find((item) => 'requestId' in item)?.['requestId']);
        return Promise.resolve({
          states: answered
            ? {
                'butler/state': {
                  state: { toolResults: [{ requestId, ok: true, text: '体检：都正常' }] },
                },
              }
            : {},
        });
      },
    });
    const reply = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'butler_health_check', arguments: {} },
    })) as { result: { content: { text: string }[]; isError: boolean } };
    expect(reply.result.isError).toBe(false);
    expect(reply.result.content[0]?.text).toContain('体检：都正常');
    expect(sent[0]).toMatchObject({
      pluginId: 'butler',
      event: 'butler/command',
      payload: { op: 'tool', tool: 'BUTLER-002', sessionId: 's1', conversationId: 'c1' },
    });
  });
});

// 覆盖：任务中心 MCP 的 held（主会话记「先不派」的待办，task_edit 改回 false 才照常排队）
import { describe, expect, it } from 'vitest';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';
import {
  claim,
  createCenter,
  type Actor,
  type Center,
  edit,
  publish,
} from '../../plugins/task-board/center.mjs';

type Rpc = Record<string, unknown>;

const NOW = 1_000;
const SCHEDULER: Actor = { role: 'scheduler' };
const DISPATCHER: Actor = { role: 'dispatcher' };

/** 把 MCP 的 tools/call 接到真任务中心：按命令动作调 center，再把任务和回执塞回假的基座回包。 */
function harness() {
  const center: Center = createCenter();
  const sent: Rpc[] = [];
  const results: Rpc[] = [];
  const sendCommand = (command: Rpc): Promise<Rpc> => {
    sent.push(command);
    const payload = command['payload'] as Rpc;
    const rawAction = payload['action'];
    const action = typeof rawAction === 'string' ? rawAction : '';
    const input = payload['input'] as Rpc;
    let result: Rpc = { ok: false, error: '测试桥不支持这个动作' };
    if (action === 'publish') result = { ...publish(center, SCHEDULER, input, NOW), action };
    if (action === 'edit') result = { ...edit(center, SCHEDULER, input, NOW), action };
    results.push(result);
    return Promise.resolve({
      states: {
        'task-board/state': {
          state: {
            center: {
              tasks: [...center.tasks.values()],
              lastResult: { requestId: payload['requestId'], ...result },
            },
          },
        },
      },
    });
  };
  return { center, sent, results, sendCommand };
}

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

async function call(server: Awaited<ReturnType<typeof ready>>, name: string, args: Rpc) {
  const reply = (await server.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as { result?: { content: { text: string }[]; isError: boolean }; error?: unknown };
  return {
    reply,
    value: reply.result ? (JSON.parse(reply.result.content[0]!.text) as Rpc) : {},
  };
}

function fullCard(label: string) {
  return {
    title: `${label} 的活`,
    goal: `${label} 的活`,
    steps: ['照做'],
    verify: '看一遍',
    taskType: '派活',
    readOnly: true,
  };
}

describe('任务中心 MCP 的 held：记「先不派」的待办', () => {
  it('task_publish 带 held:true：建成停住，派活领不走', async () => {
    const h = harness();
    const server = await ready(h.sendCommand);
    const { reply, value } = await call(server, 'task_publish', {
      ...fullCard('记着不派'),
      held: true,
    });
    expect(reply.result?.isError).toBe(false);
    expect(value['ok']).toBe(true);
    expect(h.sent[0]?.['payload']).toMatchObject({ action: 'publish', input: { held: true } });
    expect(h.center.tasks.get('t1')?.held).toBe(true);
    expect(h.center.tasks.get('t1')?.status).toBe('open');

    const taken = claim(
      h.center,
      DISPATCHER,
      { taskId: 't1', memberId: 'feng', sessionId: 's1' },
      NOW + 1,
    );
    expect(taken.ok).toBe(false);
    expect(String(taken.error)).toContain('已停下');
  });

  it('task_edit 把 held 改回 false：记 released 事件，之后照常能派', async () => {
    const h = harness();
    const server = await ready(h.sendCommand);
    await call(server, 'task_publish', { ...fullCard('现在开工'), held: true });

    const { reply, value } = await call(server, 'task_edit', {
      taskId: 't1',
      changes: { held: false },
      note: '现在开工，接着派',
    });
    expect(reply.result?.isError).toBe(false);
    expect(value['ok']).toBe(true);
    expect(h.sent[1]?.['payload']).toMatchObject({
      action: 'edit',
      input: { changes: { held: false } },
    });
    const task = h.center.tasks.get('t1');
    expect(task?.held).toBe(false);
    expect(task?.status).toBe('open');
    const released = (h.results.at(-1)?.['events'] as Rpc[] | undefined)?.some(
      (item) => item['kind'] === 'released',
    );
    expect(released).toBe(true);

    const taken = claim(
      h.center,
      DISPATCHER,
      { taskId: 't1', memberId: 'feng', sessionId: 's2' },
      NOW + 2,
    );
    expect(taken.ok).toBe(true);
    expect(h.center.tasks.get('t1')?.status).toBe('claimed');
  });

  it('不带 held 发布照旧排队、照常能派', async () => {
    const h = harness();
    const server = await ready(h.sendCommand);
    const { reply, value } = await call(server, 'task_publish', fullCard('照旧排队'));
    expect(reply.result?.isError).toBe(false);
    expect(value['ok']).toBe(true);
    expect(h.center.tasks.get('t1')?.held).toBe(false);
    expect(h.center.tasks.get('t1')?.status).toBe('open');

    const taken = claim(
      h.center,
      DISPATCHER,
      { taskId: 't1', memberId: 'feng', sessionId: 's3' },
      NOW + 3,
    );
    expect(taken.ok).toBe(true);
    expect(h.center.tasks.get('t1')?.status).toBe('claimed');
  });
});

import { describe, expect, it } from 'vitest';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const taskBoardUrl = new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href;
const { publishInputOf } = (await import(taskBoardUrl)) as {
  publishInputOf: (record: Rpc) => Rpc;
};
const payloadUrl = new URL('../../plugins/task-board/state-payload.mjs', import.meta.url).href;
const { buildCenterState } = (await import(payloadUrl)) as {
  buildCenterState: (view: unknown) => { tasks: readonly PayloadTask[] };
};

type Rpc = Record<string, unknown>;
interface PayloadTask {
  readonly id: string;
  readonly sourceConversationId?: string;
}

const SCHEDULER = { role: 'scheduler' } as const;

/** 一件写得全的任务：写范围只碰一个文件，发布不会被共享目录那条拦住。 */
function taskInput(id: string, extra: Rpc = {}): Rpc {
  return {
    id,
    title: `改 ${id}`,
    goal: `把 ${id} 改好`,
    steps: [`改 ${id}`],
    verify: '跑这件相关的单测',
    writeScope: [`plugins/demo/${id}.mjs`],
    ...extra,
  };
}

/** 照任务中心服务收命令那条路发布：命令外层带派活方对话号，由服务器交给中心。 */
function publishWith(requesterConversationId: string | undefined, id: string, extra: Rpc = {}) {
  const center = createCenterService({ now: () => 1_000 });
  const record: Rpc = {
    input: taskInput(id, extra),
    ...(requesterConversationId === undefined ? {} : { requesterConversationId }),
  };
  const result = center.act('publish', SCHEDULER, publishInputOf(record));
  expect(result.ok).toBe(true);
  return { center, result };
}

function viewedTask(center: ReturnType<typeof createCenterService>, id: string) {
  return center.view().tasks.find((task) => task.id === id);
}

function payloadTask(center: ReturnType<typeof createCenterService>, id: string) {
  return buildCenterState(center.view()).tasks.find((task) => task.id === id);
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

async function call(server: Awaited<ReturnType<typeof ready>>, name: string, args: Rpc) {
  return (await server.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as { result?: { isError: boolean } };
}

describe('任务中心记下交代它的那段对话', () => {
  it('带对话号登记的件存进任务，也随状态载荷发给界面', () => {
    const { result, center } = publishWith('conv-group-77', 't-src-1');
    expect(result.task?.sourceConversationId).toBe('conv-group-77');
    expect(viewedTask(center, 't-src-1')?.sourceConversationId).toBe('conv-group-77');
    expect(payloadTask(center, 't-src-1')?.sourceConversationId).toBe('conv-group-77');
  });

  it('不是在对话里登记的（没带对话号）这一栏是空串', () => {
    const { result, center } = publishWith(undefined, 't-src-2');
    expect(result.task?.sourceConversationId).toBe('');
    expect(payloadTask(center, 't-src-2')?.sourceConversationId).toBe('');
  });

  it('下级件没带对话号就随上级', () => {
    const { center } = publishWith('conv-parent-9', 't-parent');
    const child = center.act(
      'publish',
      SCHEDULER,
      publishInputOf({ input: taskInput('t-child', { parentId: 't-parent' }) }),
    );
    expect(child.ok).toBe(true);
    expect(child.task?.sourceConversationId).toBe('conv-parent-9');
    expect(payloadTask(center, 't-child')?.sourceConversationId).toBe('conv-parent-9');
  });

  it('task_edit 改不了这一栏：带别的改动照旧保留原对话号，只改它当场回绝', () => {
    const { center } = publishWith('conv-edit-1', 't-edit');
    const changed = center.act('edit', SCHEDULER, {
      taskId: 't-edit',
      changes: { title: '改过标题的件', sourceConversationId: 'conv-hacked' },
      note: '改标题，顺手想改来源',
    });
    expect(changed.ok).toBe(true);
    expect(changed.task?.sourceConversationId).toBe('conv-edit-1');
    expect(payloadTask(center, 't-edit')?.sourceConversationId).toBe('conv-edit-1');

    const onlySource = center.act('edit', SCHEDULER, {
      taskId: 't-edit',
      changes: { sourceConversationId: 'conv-hacked' },
      note: '只改来源',
    });
    expect(onlySource.ok).toBe(false);
    expect(payloadTask(center, 't-edit')?.sourceConversationId).toBe('conv-edit-1');
  });

  it('老存档读出来这一栏是空串', () => {
    const old = {
      id: 't-old',
      title: '老件',
      goal: '老件',
      status: 'open',
      steps: ['改老件'],
      verify: '看老件',
      writeScope: ['plugins/demo/old.mjs'],
    };
    const store = {
      load: () => ({ meta: null, tasks: [old], skipped: [] }),
      recentEvents: () => [],
    };
    const center = createCenterService({ store, now: () => 1_000 });
    expect(viewedTask(center, 't-old')?.sourceConversationId).toBe('');
    expect(payloadTask(center, 't-old')?.sourceConversationId).toBe('');
  });

  it('MCP 调 task_publish：命令带上服务起时的对话号，没起对话就不带', async () => {
    const withConv = bridge();
    const server = await ready({
      sendCommand: withConv.sendCommand,
      conversationId: 'conv-mcp-55',
    });
    await call(server, 'task_publish', { title: '登记一件' });
    expect(withConv.sent).toHaveLength(1);
    expect(withConv.sent[0]).toMatchObject({
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: {
        op: 'center',
        action: 'publish',
        requesterConversationId: 'conv-mcp-55',
      },
    });

    const noConv = bridge();
    const plain = await ready({ sendCommand: noConv.sendCommand });
    await call(plain, 'task_publish', { title: '登记一件' });
    expect(noConv.sent).toHaveLength(1);
    const payload = noConv.sent[0]!['payload'] as Rpc;
    expect(payload).not.toHaveProperty('requesterConversationId');
  });
});

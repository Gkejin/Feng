import { describe, expect, it } from 'vitest';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';

type Rpc = Record<string, unknown>;

async function ready(options: Record<string, unknown>) {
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

async function call(server: Awaited<ReturnType<typeof ready>>, name: string, args: Rpc = {}) {
  const reply = (await server.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as { result?: { content: { text: string }[]; isError: boolean }; error?: unknown };
  return reply;
}

/** 假的基座桥：广播里直接带全部任务，回执按请求编号对上。 */
function bridge(center: Rpc = {}) {
  const sent: Rpc[] = [];
  return {
    sent,
    sendCommand: (command: Rpc) => {
      sent.push(command);
      const payload = (command['payload'] ?? {}) as Rpc;
      return Promise.resolve({
        plugins: [],
        states: {
          'task-board/state': {
            state: {
              center: {
                paused: false,
                tasks: [],
                ...center,
                lastResult: { requestId: payload['requestId'], ok: true, error: '' },
              },
            },
          },
        },
      });
    },
  };
}

function task(id: string, over: Rpc = {}): Rpc {
  return {
    id,
    title: `任务${id}`,
    status: 'open',
    statusLabel: '待接手',
    version: 1,
    claim: null,
    blocked: '',
    writeScope: [],
    attempt: 0,
    updatedAt: 1_700_000_000_000,
    ...over,
  };
}

async function listIds(server: Awaited<ReturnType<typeof ready>>, args: Rpc = {}) {
  const text = (await call(server, 'task_list', args)).result!.content[0]!.text;
  return JSON.parse(text) as {
    tasks: Rpc[];
    total?: number;
    nextCursor?: string;
    hasMore?: boolean;
  };
}

describe('task_list 服务端筛选、摘要与分页', () => {
  it('默认只回摘要（编号、标题、状态、版本、执行人、排队原因），不带 submission/review；full 才带', async () => {
    const fake = bridge({
      tasks: [
        task('t1', {
          status: 'submitted',
          statusLabel: '待验收',
          claim: { memberId: 'm1' },
          blocked: '等人验收',
          submission: { summary: '改完了' },
          review: { note: '验收通过' },
        }),
      ],
    });
    const server = await ready({ sendCommand: fake.sendCommand });
    const summary = await listIds(server);
    expect(summary.tasks[0]).toMatchObject({
      id: 't1',
      title: '任务t1',
      status: 'submitted',
      version: 1,
      claimedBy: 'm1',
      blocked: '等人验收',
    });
    expect(summary.tasks[0]!['submission']).toBeUndefined();
    expect(summary.tasks[0]!['review']).toBeUndefined();

    const full = await listIds(server, { detail: 'full' });
    expect(full.tasks[0]!['submission']).toEqual({ summary: '改完了' });
    expect(full.tasks[0]!['review']).toEqual({ note: '验收通过' });
  });

  it('status 参数中文叫法和英文键都认', async () => {
    const fake = bridge({
      tasks: [task('t1', { status: 'submitted', statusLabel: '待验收' }), task('t2')],
    });
    const server = await ready({ sendCommand: fake.sendCommand });
    expect((await listIds(server, { status: '待验收' })).tasks.map((item) => item['id'])).toEqual([
      't1',
    ]);
    expect((await listIds(server, { status: 'open' })).tasks.map((item) => item['id'])).toEqual([
      't2',
    ]);
  });

  it('limit/cursor 分页翻得到第二页，total/hasMore/nextCursor 齐全', async () => {
    const tasks = Array.from({ length: 5 }, (_, i) => task(`t${i + 1}`, { status: 'open' }));
    const fake = bridge({ tasks });
    const server = await ready({ sendCommand: fake.sendCommand });

    const page1 = await listIds(server, { limit: 2 });
    expect(page1.tasks.map((item) => item['id'])).toEqual(['t1', 't2']);
    expect(page1.total).toBe(5);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBe('2');

    const page2 = await listIds(server, { limit: 2, cursor: page1.nextCursor });
    expect(page2.tasks.map((item) => item['id'])).toEqual(['t3', 't4']);
    expect(page2.nextCursor).toBe('4');

    const page3 = await listIds(server, { limit: 2, cursor: page2.nextCursor });
    expect(page3.tasks.map((item) => item['id'])).toEqual(['t5']);
    expect(page3.hasMore).toBe(false);
  });

  it('parentId、memberId、updatedAfter 筛选在服务端做，能组合', async () => {
    const fake = bridge({
      tasks: [
        task('t1', { parentId: 'p1', claim: { memberId: 'm1' }, updatedAt: 1_000 }),
        task('t2', { parentId: 'p2', claim: { memberId: 'm2' }, updatedAt: 2_000 }),
        task('t3', { parentId: 'p1', claim: { memberId: 'm1' }, updatedAt: 3_000 }),
      ],
    });
    const server = await ready({ sendCommand: fake.sendCommand });
    expect((await listIds(server, { parentId: 'p1' })).tasks.map((item) => item['id'])).toEqual([
      't1',
      't3',
    ]);
    expect((await listIds(server, { memberId: 'm1' })).tasks.map((item) => item['id'])).toEqual([
      't1',
      't3',
    ]);
    expect(
      (await listIds(server, { updatedAfter: 1_500 })).tasks.map((item) => item['id']),
    ).toEqual(['t2', 't3']);
    expect(
      (await listIds(server, { parentId: 'p1', memberId: 'm2' })).tasks.map((item) => item['id']),
    ).toEqual([]);
  });
});

import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  createTaskMcpPushHub,
  serveTaskMcpConnection,
  TASK_MCP_PUSH_DISPATCH_NOTICE,
  taskMcpPipeName,
} from '@feng/contracts';

const waitUrl = new URL('../../plugins/dispatch/mcp/wait.mjs', import.meta.url).href;

/** 盯输出的记性：只列出测试用得上的几项，形状和 wait.mjs 里那一份对齐。 */
interface StreamReporter {
  tasks: Map<string, { status: string; failures: number }>;
  events: Set<string>;
  printed: Map<string, number>;
  notices: { kind: string; status: string; message: string; taskId: string; at: number }[];
  vanished: string[];
  lookups: Map<string, number>;
  finished: Set<string>;
  failures: number;
  started: boolean;
}

const { createStreamReporter, openStreamWatch, streamLinesOfReply } = (await import(waitUrl)) as {
  createStreamReporter: () => StreamReporter;
  openStreamWatch: (opts: {
    env: Record<string, string | undefined>;
    reporter: StreamReporter;
  }) => Promise<{ close(): void } | null>;
  streamLinesOfReply: (reporter: StreamReporter, reply: unknown, at: number) => string[];
};

/** 等一个条件成立：到点还没成立就抛，别让测试空等到超时。 */
async function waitUntil(condition: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('限时内没等到条件成立');
}

describe('盯输出收到不带编号的派活通知', () => {
  it('无编号的 slot_filled 通知：reporter.notices 收下，盯输出打出带正文的一行', async () => {
    // 一条只认推送协议的最小管道：服务端就是契约里那一份，推送处自己开一个。
    const path = taskMcpPipeName(`dispatch-wait-notice-${Date.now()}-${Math.random()}`);
    const hub = createTaskMcpPushHub();
    const server = createServer((socket) => {
      socket.setEncoding('utf8');
      // 不传令牌：openStreamWatch 自己算的令牌是空串，这条最小管道不验令牌。
      serveTaskMcpConnection(socket, { sendCommand: () => Promise.resolve({}) }, undefined, hub);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => resolve());
    });

    const reporter = createStreamReporter();
    // 真走 wait.mjs 的订阅：它自己算该连哪条管道，照 FENG_MCP_PIPE 连上这条。
    const stream = await openStreamWatch({ env: { FENG_MCP_PIPE: path }, reporter });
    expect(stream).not.toBeNull();

    // 先跑一拍让 reporter 进入盯的状态：这一拍攒的旧通知不算新动静，会被清掉。
    const quietReply = {
      states: { 'task-board/state': { state: { center: { tasks: [], events: [] } } } },
    };
    expect(streamLinesOfReply(reporter, quietReply, 1_000)).toEqual([]);

    // 基座推来一条不带任务编号的空位补位通知。
    hub.publish(TASK_MCP_PUSH_DISPATCH_NOTICE, {
      kind: 'slot_filled',
      status: 'info',
      message: '空位已补上：新成员顶了缺',
      at: 1_700_000_000_000,
    });

    // 等盯输出的推送监听把这一条收进 reporter.notices。
    await waitUntil(() => reporter.notices.length === 1, 5_000);

    // 契约收下空编号：kind、message、at 照留，taskId 是空串。
    expect(reporter.notices).toHaveLength(1);
    expect(reporter.notices[0]).toMatchObject({
      kind: 'slot_filled',
      status: 'info',
      message: '空位已补上：新成员顶了缺',
      taskId: '',
      at: 1_700_000_000_000,
    });

    // 再跑一拍：派活通知打成一行，编号显示 -，正文照留。
    const lines = streamLinesOfReply(reporter, quietReply, 12_000);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('派活通知');
    expect(lines[0]).toContain('slot_filled');
    expect(lines[0]).toContain('空位已补上：新成员顶了缺');
    expect(lines[0]).toContain('- 派活通知');

    stream?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }, 30_000);
});

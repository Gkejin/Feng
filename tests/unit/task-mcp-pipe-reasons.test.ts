import { describe, expect, it, vi } from 'vitest';
import { TASK_MCP_PROTOCOL } from '../../packages/contracts/src/mcp-bridge';
import {
  serveTaskMcpConnection,
  type TaskMcpPipeSocket,
} from '../../packages/contracts/src/task-mcp-pipe';

const TOKEN = 'test-token';

function makeSocket() {
  let dataListener: ((chunk: string) => void) | undefined;
  const written: string[] = [];
  let destroyed = false;
  const socket: TaskMcpPipeSocket = {
    get destroyed() {
      return destroyed;
    },
    write(text: string) {
      written.push(text);
    },
    destroy() {
      destroyed = true;
    },
    on(event, listener) {
      if (event === 'data') dataListener = listener;
    },
  };
  return {
    socket,
    send(line: string) {
      if (dataListener === undefined) throw new Error('没有 data 监听');
      dataListener(line + String.fromCharCode(10));
    },
    async replies(): Promise<Record<string, unknown>[]> {
      await new Promise<void>((resolve) => setImmediate(resolve));
      return written.splice(0).map((line) => JSON.parse(line) as Record<string, unknown>);
    },
    isDestroyed() {
      return destroyed;
    },
  };
}

function start(sendCommand = vi.fn(() => Promise.resolve({}))) {
  const io = makeSocket();
  serveTaskMcpConnection(io.socket, { sendCommand }, TOKEN);
  return { io, sendCommand };
}

const taskCommand = {
  type: 'plugin:event',
  pluginId: 'task-board',
  event: 'task-board/command',
};

function centerCommand(action: string, role: string) {
  return {
    ...taskCommand,
    payload: { op: 'center', action, actor: { role } },
  };
}

describe('管道拒绝说清原因', () => {
  it('缺 payload 回「命令缺 payload」，不是笼统一句', async () => {
    const { io, sendCommand } = start();
    io.send(
      JSON.stringify({
        id: 'p1',
        protocol: TASK_MCP_PROTOCOL,
        token: TOKEN,
        command: { ...taskCommand },
      }),
    );
    const [reply] = await io.replies();
    expect(reply?.['ok']).toBe(false);
    expect(String(reply?.['error'])).toContain('payload');
    expect(reply?.['reason']).toBe('missing-payload');
    expect(JSON.stringify(reply)).not.toContain(TOKEN);
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('scheduler 调 heartbeat 回可用动作，不回显令牌', async () => {
    const { io, sendCommand } = start();
    io.send(
      JSON.stringify({
        id: 'p2',
        protocol: TASK_MCP_PROTOCOL,
        token: TOKEN,
        command: {
          ...taskCommand,
          payload: { op: 'center', action: 'heartbeat', actor: { role: 'scheduler' } },
        },
      }),
    );
    const [reply] = await io.replies();
    expect(reply?.['ok']).toBe(false);
    expect(String(reply?.['error'])).toContain('scheduler');
    expect(String(reply?.['error'])).toContain('heartbeat');
    expect(String(reply?.['error'])).toContain('可用');
    expect(reply?.['reason']).toBe('role-action-not-allowed');
    expect(JSON.stringify(reply)).not.toContain(TOKEN);
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it.each([
    ['executor', 'watchAlert'],
    ['scheduler', 'watchDecision'],
    ['dispatcher', 'watchAlert'],
    ['dispatcher', 'watchDecision'],
  ])('%s 调 %s 已放行，回包带回执行结果', async (role, action) => {
    const result = { forwarded: action };
    const { io, sendCommand } = start(vi.fn(() => Promise.resolve(result)));
    io.send(
      JSON.stringify({
        id: `allow-${role}-${action}`,
        protocol: TASK_MCP_PROTOCOL,
        token: TOKEN,
        command: centerCommand(action, role),
      }),
    );
    const [reply] = await io.replies();
    expect(reply?.['ok']).toBe(true);
    expect(reply?.['result']).toEqual(result);
    expect(sendCommand).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['member', 'watchAlert'],
    ['executor', 'watchDecision'],
  ])('%s 调 %s 仍按越权拦截，回包说清可用动作', async (role, action) => {
    const { io, sendCommand } = start();
    io.send(
      JSON.stringify({
        id: `deny-${role}-${action}`,
        protocol: TASK_MCP_PROTOCOL,
        token: TOKEN,
        command: centerCommand(action, role),
      }),
    );
    const [reply] = await io.replies();
    expect(reply?.['ok']).toBe(false);
    expect(reply?.['reason']).toBe('role-action-not-allowed');
    expect(String(reply?.['error'])).toContain(role);
    expect(String(reply?.['error'])).toContain(action);
    expect(String(reply?.['error'])).toContain('可用');
    expect(reply?.['result']).toBeUndefined();
    expect(JSON.stringify(reply)).not.toContain(TOKEN);
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('协议版本不对回要 feng-task-mcp/1', async () => {
    const { io, sendCommand } = start();
    io.send(
      JSON.stringify({
        id: 'p3',
        protocol: 'feng-task-mcp/9',
        token: TOKEN,
        command: { ...taskCommand, payload: { op: 'state' } },
      }),
    );
    const [reply] = await io.replies();
    expect(reply?.['ok']).toBe(false);
    expect(String(reply?.['error'])).toContain(TASK_MCP_PROTOCOL);
    expect(reply?.['reason']).toBe('bad-protocol');
    expect(JSON.stringify(reply)).not.toContain(TOKEN);
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('令牌不对断开连接，回包不回显令牌', async () => {
    const io = makeSocket();
    serveTaskMcpConnection(io.socket, { sendCommand: vi.fn() }, TOKEN);
    io.send(
      JSON.stringify({
        id: 'p4',
        protocol: TASK_MCP_PROTOCOL,
        token: 'wrong-token',
        command: { ...taskCommand, payload: { op: 'state' } },
      }),
    );
    const [reply] = await io.replies();
    expect(reply?.['ok']).toBe(false);
    expect(String(reply?.['error'])).toContain('令牌');
    expect(JSON.stringify(reply)).not.toContain(TOKEN);
    expect(io.isDestroyed()).toBe(true);
  });
});

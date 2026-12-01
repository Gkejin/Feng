import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createConnection, createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import {
  TASK_MCP_PROTOCOL,
  isTaskMcpCommand,
  isTaskMcpKnowledgeCommand,
  taskMcpPipeName,
} from '@feng/contracts';
import { startTaskMcpPipe } from '../../apps/shell/src/task-mcp-pipe';
const serverUrl = new URL('../../plugins/dispatch/mcp/server.mjs', import.meta.url).href;
const { commandTimeoutMs, connectPipeBridge } = (await import(serverUrl)) as unknown as {
  commandTimeoutMs: (command: Record<string, unknown>) => number;
  connectPipeBridge: (path: string) => Promise<{
    close: () => Promise<void>;
    sendCommand: (command: Record<string, unknown>) => Promise<unknown>;
    send: (message: Record<string, unknown>) => Promise<unknown>;
  }>;
};

function connect(path: string) {
  return new Promise<Socket>((resolve, reject) => {
    const socket = createConnection(path);
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });
}

async function closeChild(child: ChildProcessWithoutNullStreams) {
  if (child.exitCode !== null) return;
  child.stdin.end();
  await new Promise<void>((resolve) => child.once('exit', () => resolve()));
}

function testPipePath(): string {
  return taskMcpPipeName(`test-${Date.now()}-${Math.random()}`);
}

/** 往管道发一条命令，等那一行回复。 */
async function ask(path: string, command: unknown): Promise<Record<string, unknown>> {
  const socket = await connect(path);
  const reply = new Promise<string>((resolve) =>
    socket.once('data', (data) => resolve(String(data))),
  );
  socket.write(`${JSON.stringify({ protocol: TASK_MCP_PROTOCOL, id: '1', command })}\n`);
  const parsed = JSON.parse(await reply) as Record<string, unknown>;
  socket.destroy();
  return parsed;
}

const CENTER_STATE = {
  plugins: [],
  states: {
    'task-board/state': {
      state: {
        center: {
          paused: false,
          tasks: [{ id: 't1', title: '离线任务', status: 'open', writeScope: [] }],
          lastResult: null,
        },
      },
    },
  },
};

/** 起官方 stdio 入口，按 JSON-RPC 一问一答；环境变量决定它连基座还是连管道。 */
function startEntry(env: Record<string, string>) {
  const child = spawn(process.execPath, [join(process.cwd(), 'plugins/dispatch/mcp/server.mjs')], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const pending = new Map<number, (value: Record<string, unknown>) => void>();
  const timers = new Map<number, NodeJS.Timeout>();
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() === '') continue;
      const message = JSON.parse(line) as Record<string, unknown>;
      const waiter = pending.get(Number(message['id']));
      if (waiter !== undefined) {
        pending.delete(Number(message['id']));
        const timer = timers.get(Number(message['id']));
        if (timer !== undefined) clearTimeout(timer);
        timers.delete(Number(message['id']));
        waiter(message);
      }
    }
  });
  const request = (id: number, method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error('MCP 测试超时'));
      }, 5000);
      timers.set(id, timer);
      timer.unref();
    });
  return {
    async ready() {
      await request(1, 'initialize', { protocolVersion: '2025-06-18' });
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
      );
    },
    request,
    /** 工具调用的返回正文（JSON 文本）解出来。 */
    async tool(id: number, name: string, args: Record<string, unknown> = {}) {
      const reply = await request(id, 'tools/call', { name, arguments: args });
      const result = reply['result'] as { content: { text: string }[]; isError: boolean };
      return { isError: result.isError, value: JSON.parse(result.content[0]!.text) as unknown };
    },
    async close() {
      for (const timer of timers.values()) clearTimeout(timer);
      await closeChild(child);
    },
  };
}

describe('任务中心本机 MCP 管道', () => {
  // 假定时器只管超时：真等 10 分钟不现实；shouldAdvanceTime 让真实的读写和进程往来照常走。
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('按角色限制任务动作，辅助蜂群不能验收或发布', () => {
    const command = (role: string, action: string) => ({
      type: 'plugin:event',
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: { op: 'center', action, actor: { role, memberId: 'm', sessionId: 's' } },
    });
    expect(isTaskMcpCommand(command('executor', 'accept'))).toBe(false);
    expect(isTaskMcpCommand(command('executor', 'publish'))).toBe(false);
    expect(isTaskMcpCommand(command('executor', 'current'))).toBe(true);
    expect(isTaskMcpCommand(command('scheduler', 'accept'))).toBe(true);
  });

  it('任务中心新动作经管道放行：调度和派发能做提议、审批、自己动手和暂停续做，成员只能提议', () => {
    const command = (role: string, action: string) => ({
      type: 'plugin:event',
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: { op: 'center', action, actor: { role, memberId: 'm', sessionId: 's' } },
    });
    for (const action of ['startBySelf', 'pause', 'resume', 'propose', 'approveProposal']) {
      expect(isTaskMcpCommand(command('scheduler', action))).toBe(true);
      expect(isTaskMcpCommand(command('dispatcher', action))).toBe(true);
    }
    expect(isTaskMcpCommand(command('member', 'propose'))).toBe(true);
    expect(isTaskMcpCommand(command('member', 'approveProposal'))).toBe(false);
    expect(isTaskMcpCommand(command('member', 'publish'))).toBe(false);
  });

  it('查知识库的命令：问题不能空、段数 1 到 10、行号从 1 起', () => {
    const search = (extra: Record<string, unknown>) => ({
      type: 'knowledge',
      op: 'search',
      question: '按钮',
      ...extra,
    });
    expect(isTaskMcpKnowledgeCommand(search({}))).toBe(true);
    expect(isTaskMcpKnowledgeCommand(search({ question: '  ' }))).toBe(false);
    expect(isTaskMcpKnowledgeCommand(search({ limit: 11 }))).toBe(false);
    expect(isTaskMcpKnowledgeCommand(search({ limit: 2.5 }))).toBe(false);
    const read = (extra: Record<string, unknown>) => ({
      type: 'knowledge',
      op: 'read',
      file: 'a.md',
      ...extra,
    });
    expect(isTaskMcpKnowledgeCommand(read({ startLine: 3, endLine: 9 }))).toBe(true);
    expect(isTaskMcpKnowledgeCommand(read({ startLine: 0 }))).toBe(false);
    expect(isTaskMcpKnowledgeCommand(read({ file: '' }))).toBe(false);
    expect(isTaskMcpKnowledgeCommand({ type: 'knowledge', op: 'write', file: 'a.md' })).toBe(false);
  });

  it('只转发任务清单和派活命令，其他插件命令当场拒绝', async () => {
    const path = testPipePath();
    const sent: unknown[] = [];
    const pipe = await startTaskMcpPipe(
      (command) => {
        sent.push(command);
        return Promise.resolve({
          plugins: [],
          states: { 'task-board/state': { state: { center: { tasks: [] } } } },
        });
      },
      { path },
    );
    const reply = await ask(path, {
      type: 'plugin:event',
      pluginId: 'settings',
      event: 'settings/command',
      payload: {},
    });
    expect(reply).toMatchObject({ ok: false, error: '不是允许的任务中心命令' });
    expect(sent).toEqual([]);
    await pipe.close();
  });

  it('查知识库的命令由外壳自己答，不转给插件；外壳没接上就说清', async () => {
    const path = testPipePath();
    const sent: unknown[] = [];
    const asked: unknown[] = [];
    const pipe = await startTaskMcpPipe(
      (command) => {
        sent.push(command);
        return Promise.resolve({});
      },
      {
        path,
        knowledge: (command) => {
          asked.push(command);
          return Promise.resolve({ passages: [] });
        },
      },
    );
    const command = { type: 'knowledge', op: 'search', question: '按钮' };
    expect(await ask(path, command)).toMatchObject({ ok: true, result: { passages: [] } });
    expect(asked).toEqual([command]);
    expect(sent).toEqual([]);
    await pipe.close();

    const bare = await startTaskMcpPipe(() => Promise.resolve({}), { path });
    expect(await ask(path, command)).toMatchObject({
      ok: false,
      error: '这个版本的风还查不了知识库',
    });
    await bare.close();
  });

  it('同名管道已被占用时返回只读句柄，不拖垮第二个实例', async () => {
    const path = testPipePath();
    const first = await startTaskMcpPipe(() => Promise.resolve({ plugins: [], states: {} }), {
      path,
    });
    const second = await startTaskMcpPipe(() => Promise.resolve({ plugins: [], states: {} }), {
      path,
    });
    expect(second.path).toBe(path);
    await second.close();
    const socket = await connect(path);
    socket.destroy();
    await first.close();
  });

  it('官方 stdio MCP 入口经管道列出工具、读任务、搜笔记，不访问网络', async () => {
    const path = testPipePath();
    const pipe = await startTaskMcpPipe(() => Promise.resolve(CENTER_STATE), {
      path,
      knowledge: (command) => Promise.resolve({ echo: command }),
    });
    const entry = startEntry({ FENG_MCP_PIPE: path, FENG_BASE_PORT: '', FENG_BASE_TOKEN: '' });
    try {
      await entry.ready();
      const listed = await entry.request(2, 'tools/list');
      const tools = (listed['result'] as { tools: { name: string }[] }).tools;
      expect(tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining(['task_publish', 'knowledge_search', 'knowledge_read']),
      );
      const called = await entry.request(3, 'tools/call', { name: 'task_list', arguments: {} });
      expect(JSON.stringify(called['result'])).toContain('离线任务');
      expect(await entry.tool(4, 'knowledge_search', { question: '按钮', limit: 3 })).toEqual({
        isError: false,
        value: { echo: { type: 'knowledge', op: 'search', question: '按钮', limit: 3 } },
      });
    } finally {
      await entry.close();
      await pipe.close();
    }
  });

  it('派活起的成员连基座干活，查知识库另走本机管道；管道连不上给人话原因', async () => {
    const path = testPipePath();
    const token = 'test-base-token';
    const base = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => base.once('listening', () => resolve()));
    const port = (base.address() as { port: number }).port;
    base.on('connection', (socket) => {
      socket.on('message', (data: Buffer) => {
        const message = JSON.parse(data.toString('utf8')) as { requestId: string };
        socket.send(
          JSON.stringify({ ...CENTER_STATE.states['task-board/state'], type: 'task-board/state' }),
        );
        socket.send(
          JSON.stringify({ type: 'plugins:state', requestId: message.requestId, plugins: [] }),
        );
      });
    });
    const entry = startEntry({
      FENG_MCP_PIPE: path,
      FENG_BASE_PORT: String(port),
      FENG_BASE_TOKEN: token,
      FENG_TASK_ROLE: 'executor',
      FENG_MEMBER_ID: 'feng',
      FENG_SESSION_ID: 's1',
    });
    try {
      await entry.ready();
      // 管道还没开：搜笔记失败，但不拖垮这条线，任务工具照常。
      const offline = await entry.tool(2, 'knowledge_search', { question: '按钮' });
      expect(offline.isError).toBe(true);
      expect(JSON.stringify(offline.value)).toContain('连不上风，查不了知识库');

      const pipe = await startTaskMcpPipe(() => Promise.resolve({}), {
        path,
        knowledge: (command) => Promise.resolve({ echo: command }),
      });
      try {
        expect(
          await entry.tool(3, 'knowledge_read', { file: '记忆/界面.md', startLine: 2 }),
        ).toEqual({
          isError: false,
          value: { echo: { type: 'knowledge', op: 'read', file: '记忆/界面.md', startLine: 2 } },
        });
      } finally {
        await pipe.close();
      }
    } finally {
      await entry.close();
      await new Promise<void>((resolve) => base.close(() => resolve()));
    }
  });

  it('风重启后管道断开：第一条命令自动重连，不用再发第二遍', async () => {
    const path = testPipePath();
    const first = await startTaskMcpPipe(() => Promise.resolve(CENTER_STATE), { path });
    const entry = startEntry({
      FENG_MCP_PIPE: path,
      FENG_BASE_PORT: '',
      FENG_BASE_TOKEN: '',
      FENG_DATA_DIR: '',
    });
    try {
      await entry.ready();
      // 先用一次，让入口把这条管道缓存起来
      expect((await entry.tool(2, 'task_list')).isError).toBe(false);
      // 模拟风关了：外壳把 socket 全断开，入口的 close 事件把缓存清掉
      await first.close();
      await new Promise((resolve) => setTimeout(resolve, 100));
      // 风重启：同一个管道名重新监听
      const second = await startTaskMcpPipe(() => Promise.resolve(CENTER_STATE), {
        path,
        knowledge: (command) => Promise.resolve({ echo: command }),
      });
      try {
        const task = await entry.tool(3, 'task_list');
        expect(task.isError).toBe(false);
        expect(JSON.stringify(task.value)).toContain('离线任务');
        const note = await entry.tool(4, 'knowledge_search', { question: '按钮' });
        expect(note.isError).toBe(false);
        expect(JSON.stringify(note.value)).toContain('search');
      } finally {
        await second.close();
      }
    } finally {
      await entry.close();
    }
  });

  it('超时按命令定：普通命令 30 秒就报超时，交 Gemini 等到 10 分钟才报', async () => {
    expect(commandTimeoutMs({ type: 'plugin:event' })).toBe(30000);
    expect(commandTimeoutMs({ type: 'knowledge', op: 'search', question: '按钮' })).toBe(120000);
    expect(commandTimeoutMs({ type: 'gemini', op: 'result', id: 'g1' })).toBe(600000);

    // 风那头收下了却一直不答，专看入口什么时候放弃。
    const path = testPipePath();
    const server = createServer((socket) => {
      socket.on('data', () => undefined);
      socket.on('error', () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(path, () => resolve()));
    const bridge = await connectPipeBridge(path);
    try {
      const seen: { normal?: Error; gemini?: Error; geminiDone: boolean } = { geminiDone: false };
      const normal = bridge
        .sendCommand({ pluginId: 'task-board', event: 'task-board/command', payload: {} })
        .catch((error: Error) => {
          seen.normal = error;
        });
      const gemini = bridge.send({ type: 'gemini', op: 'result', id: 'g1' }).then(
        () => {
          seen.geminiDone = true;
        },
        (error: Error) => {
          seen.geminiDone = true;
          seen.gemini = error;
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      await vi.advanceTimersByTimeAsync(30000);
      await normal;
      expect(seen.normal?.message).toBe('任务中心管道超时（等了 1 分钟）');
      // 同一时刻 Gemini 那条还在等：30 秒不该把它掐掉。
      expect(seen.geminiDone).toBe(false);
      // 已经推了 30 秒，再推 9 分 30 秒才到 Gemini 的 10 分钟。
      await vi.advanceTimersByTimeAsync(9.5 * 60 * 1000);
      await gemini;
      expect(seen.gemini?.message).toBe('任务中心管道超时（gemini，等了 10 分钟）');
    } finally {
      await bridge.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('连续两次都连不上：任务中心和知识库按原说法报错', async () => {
    const path = testPipePath(); // 没有风在听
    const entry = startEntry({
      FENG_MCP_PIPE: path,
      FENG_BASE_PORT: '',
      FENG_BASE_TOKEN: '',
      FENG_DATA_DIR: '',
    });
    try {
      await entry.ready();
      const task = await entry.tool(2, 'task_list');
      expect(task.isError).toBe(true);
      expect(JSON.stringify(task.value)).toContain('连不上风');
      const note = await entry.tool(3, 'knowledge_search', { question: '按钮' });
      expect(note.isError).toBe(true);
      expect(JSON.stringify(note.value)).toContain('连不上风，查不了知识库');
    } finally {
      await entry.close();
    }
  });
});

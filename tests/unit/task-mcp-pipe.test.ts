import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isTaskMcpCommand, isTaskMcpKnowledgeCommand, taskMcpPipeName } from '@feng/contracts';
const serverUrl = new URL('../../plugins/dispatch/mcp/server.mjs', import.meta.url).href;
const { commandTimeoutMs, connectPipeBridge, formatWaitDuration, shouldResend, UNCERTAIN_TEXT } =
  (await import(serverUrl)) as unknown as {
    commandTimeoutMs: (command: Record<string, unknown>) => number;
    shouldResend: (error: unknown, command: Record<string, unknown>) => boolean;
    UNCERTAIN_TEXT: string;
    formatWaitDuration: (ms: number) => string;
    connectPipeBridge: (path: string) => Promise<{
      close: () => Promise<void>;
      sendCommand: (command: Record<string, unknown>) => Promise<unknown>;
      send: (message: Record<string, unknown>) => Promise<unknown>;
    }>;
  };

async function closeChild(child: ChildProcessWithoutNullStreams) {
  if (child.exitCode !== null) return;
  child.stdin.end();
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function testPipePath(): string {
  return taskMcpPipeName(`test-${Date.now()}-${Math.random()}`);
}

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

  it('派活角色经管道能做心跳、交回、卡住、放回、续期、看当前，调度仍不认这一套', () => {
    const command = (role: string, action: string) => ({
      type: 'plugin:event',
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: { op: 'center', action, actor: { role, memberId: 'm', sessionId: 's' } },
    });
    // 命令行会话跑活的是派发角色：这六个以前全被管道拦住，做完的活从没进过待验收。
    for (const action of ['heartbeat', 'submit', 'stuck', 'requeue', 'renew', 'current']) {
      expect(isTaskMcpCommand(command('dispatcher', action))).toBe(true);
    }
    // 调度不变：交回、心跳这些是跑活的那头干的。
    expect(isTaskMcpCommand(command('scheduler', 'publish'))).toBe(true);
    expect(isTaskMcpCommand(command('scheduler', 'submit'))).toBe(false);
    expect(isTaskMcpCommand(command('scheduler', 'heartbeat'))).toBe(false);
    expect(isTaskMcpCommand(command('scheduler', 'requeue'))).toBe(false);
    // 执行者认看当前、卡住、续期，心跳也要放行（t2109：跑活的要能报活）。
    for (const action of ['current', 'stuck', 'renew', 'heartbeat']) {
      expect(isTaskMcpCommand(command('executor', action))).toBe(true);
    }
    for (const action of ['submit', 'requeue', 'publish', 'accept']) {
      expect(isTaskMcpCommand(command('executor', action))).toBe(false);
    }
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

  it('超时按命令定：普通命令和 Gemini 都 30 秒就报超时，查知识库等两分钟', async () => {
    expect(commandTimeoutMs({ type: 'plugin:event' })).toBe(30000);
    expect(commandTimeoutMs({ type: 'knowledge', op: 'search', question: '按钮' })).toBe(120000);
    // 派活 MCP 已不带 Gemini 工具（问 Gemini 只走独立连接器），不再有 10 分钟那档，照普通命令等。
    expect(commandTimeoutMs({ type: 'gemini', op: 'result', id: 'g1' })).toBe(30000);
    // 报给用户的时长按真实时间写：不满一分钟按秒说，满一分钟才按分钟说。
    expect(formatWaitDuration(30000)).toBe('30 秒');
    expect(formatWaitDuration(120000)).toBe('2 分钟');
    expect(formatWaitDuration(600000)).toBe('10 分钟');

    // 风那头收下了却一直不答，专看入口什么时候放弃。
    const path = testPipePath();
    const server = createServer((socket) => {
      socket.on('data', () => undefined);
      socket.on('error', () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(path, () => resolve()));
    const bridge = await connectPipeBridge(path);
    try {
      const seen: { normal?: Error; gemini?: Error; knowledge?: Error; geminiDone: boolean } = {
        geminiDone: false,
      };
      const normal = bridge
        .sendCommand({ pluginId: 'task-board', event: 'task-board/command', payload: {} })
        .catch((error: Error) => {
          seen.normal = error;
        });
      const knowledge = bridge.send({ type: 'knowledge', op: 'search', question: '按钮' }).then(
        () => undefined,
        (error: Error) => {
          seen.knowledge = error;
        },
      );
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
      // 等 30 秒就放弃，照实数报 30 秒，别写成「等了 1 分钟」。
      expect(seen.normal?.message).toBe('任务中心管道超时（等了 30 秒）');
      // Gemini 那条也照普通命令 30 秒放弃；同一条连接先超时的那条已把连接作废，
      // 它要么也报超时、要么报连接断了（外面见这句会重连），总之不再干等。
      await gemini;
      expect(seen.geminiDone).toBe(true);
      expect(['任务中心管道超时（等了 30 秒）', UNCERTAIN_TEXT]).toContain(seen.gemini?.message);
      // 连接作废了，还在等的知识库查询当场收到「可能已送到」，不再等满两分钟。
      await knowledge;
      expect(seen.knowledge?.message).toBe(UNCERTAIN_TEXT);
    } finally {
      await bridge.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // 查知识库单独一条连接：那档等两分钟，报「等了 2 分钟」，带类型名。
    const quiet = createServer((socket) => {
      socket.on('data', () => undefined);
      socket.on('error', () => undefined);
    });
    const quietPath = testPipePath();
    await new Promise<void>((resolve) => quiet.listen(quietPath, () => resolve()));
    const alone = await connectPipeBridge(quietPath);
    try {
      let knowledgeError: Error | undefined;
      const asked = alone
        .send({ type: 'knowledge', op: 'search', question: '按钮' })
        .catch((error: Error) => {
          knowledgeError = error;
        });
      await new Promise((resolve) => setTimeout(resolve, 50));
      await vi.advanceTimersByTimeAsync(120000);
      await asked;
      expect(knowledgeError?.message).toBe('任务中心管道超时（knowledge，等了 2 分钟）');
    } finally {
      await alone.close();
      await new Promise<void>((resolve) => quiet.close(() => resolve()));
    }
  });

  it('写出去等不到回话：这条连接当场作废、通知外面丢缓存，不在死连接上接着干等', async () => {
    const path = testPipePath();
    const server = createServer((socket) => {
      socket.on('data', () => undefined);
      socket.on('error', () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(path, () => resolve()));
    let dropped = 0;
    const bridge = await (
      connectPipeBridge as unknown as (
        path: string,
        onclose: () => void,
      ) => ReturnType<typeof connectPipeBridge>
    )(path, () => {
      dropped += 1;
    });
    try {
      let first: Error | undefined;
      const pending = bridge
        .sendCommand({ pluginId: 'dispatch', event: 'dispatch/command', payload: { op: 'state' } })
        .catch((error: Error) => {
          first = error;
        });
      await new Promise((resolve) => setTimeout(resolve, 50));
      await vi.advanceTimersByTimeAsync(30000);
      await pending;
      expect(first?.message).toContain('任务中心管道超时');
      expect(dropped).toBeGreaterThanOrEqual(1);
      // 作废后的连接不再发：当场报断了，外面见这句会重连。
      await expect(
        bridge.sendCommand({ pluginId: 'dispatch', event: 'dispatch/command', payload: {} }),
      ).rejects.toThrow('风关了，管道断了');
    } finally {
      await bridge.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('等不到回话作废连接：超时那条和连带被拒的标「可能已生效」，只有带请求号的和查资料库才重发', async () => {
    const path = testPipePath();
    const server = createServer((socket) => {
      socket.on('data', () => undefined);
      socket.on('error', () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(path, () => resolve()));
    const bridge = await connectPipeBridge(path);
    const groupMessage = {
      pluginId: 'groups',
      event: 'groups/command',
      payload: { op: 'message', text: '大家好' },
    };
    try {
      const errors: (Error & { uncertain?: boolean })[] = [];
      const first = bridge
        .sendCommand({ pluginId: 'task-board', event: 'task-board/command', payload: {} })
        .catch((error: Error) => errors.push(error));
      await new Promise((resolve) => setTimeout(resolve, 20));
      const second = bridge.sendCommand(groupMessage).catch((error: Error) => errors.push(error));
      await new Promise((resolve) => setTimeout(resolve, 30));
      await vi.advanceTimersByTimeAsync(30000);
      await first;
      await second;
      expect(errors).toHaveLength(2);
      expect(errors.every((error) => error.uncertain === true)).toBe(true);
      // 群消息不带请求号：不重发，照实报可能已生效。
      expect(shouldResend(errors[1], groupMessage)).toBe(false);
      expect(errors[1]?.message).toBe(UNCERTAIN_TEXT);
      // 带请求号的写命令、查资料库：风按请求号认得出同一笔 / 只读，重发无害。
      const withId = {
        pluginId: 'dispatch',
        event: 'dispatch/command',
        payload: { op: 'dispatch', requestId: 'r-1' },
      };
      expect(shouldResend(errors[1], withId)).toBe(true);
      expect(shouldResend(errors[1], { type: 'knowledge', op: 'search', question: '按钮' })).toBe(
        true,
      );
      // 风自己关掉的管道（命令没送出去）照旧重发。
      expect(shouldResend(new Error('风关了，管道断了'), groupMessage)).toBe(true);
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

  it('环境没带 FENG_NO_AUTOSTART 时连不上也不拉起后台，照直写回包', async () => {
    const { mkdtempSync, mkdirSync, readdirSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const nodePath = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const { openStore } = await import('../../packages/store/src/index');

    const root = mkdtempSync(nodePath.join(tmpdir(), 'feng-mcp-noautostart-'));
    try {
      const dataDir = nodePath.join(root, '数据');
      const spawnRoot = nodePath.join(root, '启动器');
      mkdirSync(nodePath.join(dataDir, '设置'), { recursive: true });
      mkdirSync(spawnRoot, { recursive: true });
      // 直写桥要有真的 settings.db；否则退到待写文件，验不出「直写」。
      const migrationsDir = fileURLToPath(
        new URL('../../packages/store/migrations', import.meta.url),
      );
      const store = openStore(nodePath.join(dataDir, '设置', 'settings.db'), migrationsDir);
      store.close();

      // 把默认 launch 建启动器的目录隔出来：它一被调就会在这里留下 feng-base-launch-*。
      // 外层可能带了开关，这一趟明确去掉，专验调用处自己不拉起。
      const savedNoAutostart = process.env['FENG_NO_AUTOSTART'];
      delete process.env['FENG_NO_AUTOSTART'];
      let entry: ReturnType<typeof startEntry> | undefined;
      try {
        entry = startEntry({
          FENG_DATA_DIR: dataDir,
          FENG_MCP_PIPE: nodePath.join(root, '没有风的管道'),
          FENG_BASE_PORT: '',
          FENG_BASE_TOKEN: '',
          TEMP: spawnRoot,
          TMP: spawnRoot,
        });
        await entry.ready();
        const task = await entry.tool(2, 'task_list');
        // 连不上没报「连不上风」：走了直写桥，从 settings.db 读回任务中心。
        expect(task.isError).toBe(false);
        // 开关没带，也没调默认 launch 去 spawn 常驻后台。
        expect(readdirSync(spawnRoot).some((name) => name.startsWith('feng-base-launch-'))).toBe(
          false,
        );
      } finally {
        if (entry !== undefined) await entry.close();
        if (savedNoAutostart !== undefined) process.env['FENG_NO_AUTOSTART'] = savedNoAutostart;
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});

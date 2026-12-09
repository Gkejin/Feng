import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createTaskMcpPushHub,
  isTaskMcpPushFrame,
  openTaskMcpPushStream,
  parsePluginEvent,
  parseTaskMcpDispatchNoticePayload,
  readTaskMcpServerFrame,
  serveTaskMcpConnection,
  sharedTaskMcpPushHub,
  TASK_MCP_PROTOCOL,
  TASK_MCP_PUSH_DISPATCH_NOTICE,
  TASK_MCP_PUSH_TASK_CHANGED,
  taskMcpPipeName,
  STARTUP_STAGE_FILE_NAME,
  type BaseRuntimeAddress,
  type PluginManifest,
} from '@feng/contracts';
import { startTaskMcpPipe } from '../../apps/base/src/task-mcp-pipe';
import { runtimeAddressPath } from '../../apps/base/src/data-dir';
import {
  createBaseBootDir,
  spawnShellBase,
  spawnStandaloneBase,
  stopBase,
  type BaseProcess,
} from './base-standalone-boot';

const serverUrl = new URL('../../plugins/dispatch/mcp/server.mjs', import.meta.url).href;
const coreUrl = new URL('../../plugins/dispatch/mcp/core.mjs', import.meta.url).href;
const { createMcpServer } = (await import(coreUrl)) as unknown as {
  createMcpServer: (options?: Record<string, unknown>) => {
    handleMessage(message: Record<string, unknown>): Promise<unknown>;
  };
};
const { connectPipeBridge } = (await import(serverUrl)) as unknown as {
  connectPipeBridge: (
    path: string,
    onclose?: null,
    token?: string,
  ) => Promise<{
    close: () => Promise<void>;
    sendCommand: (command: Record<string, unknown>) => Promise<unknown>;
  }>;
};

/** 每次用一个带随机后缀的管道名：别和本机正开着的风抢同一个名字。 */
function testPipePath(): string {
  return taskMcpPipeName(`base-pipe-test-${Date.now()}-${Math.random()}`);
}

interface FakeBus {
  on(event: string, listener: (payload: unknown) => void): () => void;
  emit(event: string, payload: Record<string, unknown>): void;
  /** 还挂着几条监听：收尾时核对有没有摘干净。 */
  count(): number;
}

/** 基座里的插件事件总线：命令进、状态事件出，形状和真基座一样。 */
function createFakeBus(): FakeBus {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  return {
    on(event, listener) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
    emit(event, payload) {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
    count() {
      let total = 0;
      for (const set of listeners.values()) total += set.size;
      return total;
    },
  };
}

// 状态事件按契约要过 parsePluginEvent：tasks、decisions、logs、usageByGroup 都得是数组。
const TASK_BOARD_STATE = {
  type: 'task-board/state',
  pluginId: 'task-board',
  state: {
    tasks: [],
    decisions: [],
    logs: [],
    usageByGroup: [],
    center: {
      paused: false,
      tasks: [{ id: 't1', title: '离线任务', status: 'open', writeScope: [] }],
      lastResult: null,
    },
  },
};

const manifests = (): readonly PluginManifest[] => [
  { id: 'task-board' } as unknown as PluginManifest,
];

/** 基座内部的插件通道：收到任务中心命令就同步回一份状态，和 task-board 插件一样。 */
function createFakeChannel(bus: FakeBus, sent: unknown[]) {
  return {
    emit: (event: string, payload: Record<string, unknown>): void => {
      sent.push({ event, payload });
      if (event === 'task-board/command') bus.emit('task-board/state', TASK_BOARD_STATE);
    },
  };
}

function taskListStates(result: unknown): { center: { tasks: { title: string }[] } } {
  const states = (
    result as { states: Record<string, { state: { center: { tasks: { title: string }[] } } }> }
  ).states;
  const board = states['task-board/state'];
  if (board === undefined) throw new Error('回包里没有任务中心状态');
  return board.state;
}

const bootDirs: string[] = [];
const tempDirs: string[] = [];
const children: BaseProcess[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-base-pipe-'));
  tempDirs.push(dir);
  return dir;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForAddress(
  file: string,
  base: BaseProcess,
  accept: (address: BaseRuntimeAddress) => boolean = () => true,
): Promise<BaseRuntimeAddress> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (base.child.exitCode !== null) {
      throw new Error(`基座没起来就退了（退出码 ${String(base.child.exitCode)}）：${base.text()}`);
    }
    try {
      const address = JSON.parse(readFileSync(file, 'utf8')) as BaseRuntimeAddress;
      if (accept(address)) return address;
    } catch {
      // 还没写出来，接着等。
    }
    await sleep(100);
  }
  throw new Error(`限时内没读到基座地址文件 ${file}：${base.text()}`);
}

describe('基座自己开的任务中心管道', () => {
  it('Marvis 实际发的 acp/state（带收口原因）过得了契约，回包里就是解析后的那份', async () => {
    const path = testPipePath();
    const bus = createFakeBus();
    const started = await startTaskMcpPipe({
      path,
      platform: 'win32',
      token: 'test-token',
      manifests,
      emit: () => undefined,
      events: bus,
    });
    expect(started.kind).toBe('started');
    if (started.kind !== 'started') return;
    // Marvis 的 emitState 实际发的形状：对话编号和收口原因都在 state 里，不在事件外层。
    const frame = {
      type: 'acp/state',
      pluginId: 'member-marvis',
      memberId: 'marvis',
      sessionId: 'marvis-1',
      status: 'closed',
      state: {
        sessionId: 'marvis-1',
        round: 1,
        conversationId: 'conv-1',
        conversation: [
          { role: 'user', text: '题目' },
          { role: 'agent', text: '回答' },
        ],
        reason: '这一轮跑完，回答已交回',
      },
    };
    expect(parsePluginEvent(frame)).not.toBeNull();
    const bridge = await connectPipeBridge(path, null, 'test-token');
    try {
      bus.emit('acp/state', frame);
      const result = (await bridge.sendCommand({
        pluginId: 'task-board',
        event: 'task-board/command',
        payload: { op: 'state' },
      })) as { states: Record<string, { state?: { reason?: string; conversationId?: string } }> };
      const stored = result.states['acp/state'];
      expect(stored?.state?.reason).toBe('这一轮跑完，回答已交回');
      expect(stored?.state?.conversationId).toBe('conv-1');
    } finally {
      await bridge.close();
      await started.pipe.close();
    }
    expect(bus.count()).toBe(0);
  });

  it('MCP 客户端连上就能拿到任务中心，回包和外壳那条管道一个形状', async () => {
    const path = testPipePath();
    const bus = createFakeBus();
    const sent: unknown[] = [];
    const channel = createFakeChannel(bus, sent);
    const started = await startTaskMcpPipe({
      path,
      platform: 'win32',
      token: 'test-token',
      manifests,
      emit: channel.emit,
      events: bus,
    });
    expect(started.kind).toBe('started');
    if (started.kind !== 'started') return;
    const bridge = await connectPipeBridge(path, null, 'test-token');
    try {
      const result = await bridge.sendCommand({
        pluginId: 'task-board',
        event: 'task-board/command',
        payload: { op: 'state' },
      });
      expect(taskListStates(result).center.tasks[0]?.title).toBe('离线任务');
      expect(sent).toHaveLength(1);
    } finally {
      await bridge.close();
      await started.pipe.close();
    }
    // 关掉管道时把状态监听一起摘干净，别在基座的事件总线上留手尾。
    expect(bus.count()).toBe(0);
  });

  it('同名管道已被占用：不静默成功，报「已被占用」交给调用方退出', async () => {
    const path = testPipePath();
    const bus = createFakeBus();
    const channel = createFakeChannel(bus, []);
    const options = {
      path,
      platform: 'win32' as const,
      token: 'test-token',
      manifests,
      emit: channel.emit,
      events: bus,
    };
    const first = await startTaskMcpPipe(options);
    expect(first.kind).toBe('started');
    const second = await startTaskMcpPipe(options);
    expect(second).toEqual({ kind: 'busy', path });
    if (first.kind === 'started') await first.pipe.close();
  });

  describe.runIf(process.platform === 'win32')('真起一个单独跑的基座', () => {
    let bootDir = '';

    beforeAll(() => {
      bootDir = createBaseBootDir();
      bootDirs.push(bootDir);
    }, 120_000);

    it('外壳带起的基座也开管道：connectPipeBridge 连上，发查看清单有回包', async () => {
      const pipePath = testPipePath();
      const tmp = makeTempDir();
      const dataDir = join(tmp, '数据');
      const base = spawnShellBase({
        bootDir,
        tmp,
        dataDir,
        env: { FENG_MCP_PIPE: pipePath },
      });
      children.push(base);
      const address = await waitForAddress(runtimeAddressPath(dataDir), base);
      // 基座把自己实际开的管道写进地址文件，客户端照它连。
      expect(address.pipe).toBe(pipePath);
      // 外壳带起的基座没有 --standalone，照样把管道开出来。
      expect(base.child.spawnargs).not.toContain('--standalone');
      const bridge = await connectPipeBridge(pipePath, null, address.token);
      try {
        const result = await bridge.sendCommand({
          pluginId: 'task-board',
          event: 'task-board/command',
          payload: { op: 'state' },
        });
        // 真的基座里任务中心是空的（没有塞种子任务）：这条只验「连得上、有回包、形状对」，
        // 「离线任务」是上面那条用例里假总线的夹具，断言留在那里。
        expect(Array.isArray(taskListStates(result).center.tasks)).toBe(true);
      } finally {
        await bridge.close();
        expect(await stopBase(base)).toBe(0);
      }
    }, 120_000);

    it('管道由基座开：MCP 客户端连上列出任务；同名管道被别的数据文件夹占着时以 1 退出并写失败记录', async () => {
      const pipePath = testPipePath();
      const tmp = makeTempDir();
      const first = spawnStandaloneBase({
        bootDir,
        tmp,
        dataDir: join(tmp, '数据甲'),
        env: { FENG_MCP_PIPE: pipePath },
      });
      children.push(first);
      const address = await waitForAddress(runtimeAddressPath(join(tmp, '数据甲')), first);
      expect(address.pid).toBe(first.child.pid);
      expect(address.pipe).toBe(pipePath);
      // 管道在地址文件之前就开好了，地址一出现就能连。
      const bridge = await connectPipeBridge(pipePath, null, address.token);
      try {
        const result = await bridge.sendCommand({
          pluginId: 'task-board',
          event: 'task-board/command',
          payload: { op: 'state' },
        });
        const center = taskListStates(result).center as { tasks: unknown[] };
        expect(Array.isArray(center.tasks)).toBe(true);
      } finally {
        await bridge.close();
      }

      // 另一个数据文件夹的基座抢同一个管道名：单实例锁拦不住，靠管道这层兜底。
      const second = spawnStandaloneBase({
        bootDir,
        tmp,
        dataDir: join(tmp, '数据乙'),
        env: { FENG_MCP_PIPE: pipePath },
      });
      children.push(second);
      // 这一趟不能悄悄当成功退掉：以 1 退出，并在自己的数据文件夹里留下失败记录，
      // 壳读得到「为什么退」，不会只报「卡在装插件」。
      expect(await second.exited).toBe(1);
      expect(second.text()).toContain('已有后台在用这个管道');
      const secondFailure = JSON.parse(
        readFileSync(join(tmp, '数据乙', STARTUP_STAGE_FILE_NAME), 'utf8'),
      ) as { stage: string; message: string };
      expect(secondFailure.stage).toBe('装插件');
      expect(secondFailure.message).toContain('MCP 管道已被另一个数据文件夹的基座占用');
      // 第一个照旧服务，管道没被抢走。
      const again = await connectPipeBridge(pipePath, null, address.token);
      try {
        const result = await again.sendCommand({
          pluginId: 'task-board',
          event: 'task-board/command',
          payload: { op: 'state' },
        });
        expect(taskListStates(result).center).toBeDefined();
      } finally {
        await again.close();
      }
      expect(await stopBase(first)).toBe(0);
    }, 120_000);

    afterEach(() => {
      for (const base of children.splice(0)) {
        if (base.child.exitCode === null && base.child.signalCode === null) {
          base.child.kill('SIGKILL');
        }
      }
      for (const dir of tempDirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    });

    afterAll(() => {
      for (const dir of bootDirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

describe('管道推送帧', () => {
  /** 一条只认推送协议的最小管道：回包由调用方给，服务端就是契约里那一份。 */
  async function startPushPipe(
    sendCommand: (command: unknown) => Promise<unknown>,
    hub?: unknown,
  ): Promise<{ path: string; close: () => Promise<void> }> {
    const path = testPipePath();
    const server = createServer((socket) => {
      socket.setEncoding('utf8');
      serveTaskMcpConnection(socket, { sendCommand }, 'test-token', hub as never);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => {
        resolve();
      });
    });
    return {
      path,
      close: () =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
    };
  }

  /** 会改状态的一条任务中心命令：验收这件事该推一帧。 */
  const ACCEPT = {
    pluginId: 'task-board',
    event: 'task-board/command',
    payload: {
      op: 'center',
      action: 'accept',
      actor: { role: 'scheduler' },
      input: { taskId: 't1' },
    },
  };

  /** 等这一趟被叫醒：到点还没醒就当没收到推送（返回 false）。 */
  async function wokeWithin(pushed: Promise<void>, ms: number): Promise<boolean> {
    const timeout = new Promise<boolean>((resolve) => {
      setTimeout(() => {
        resolve(false);
      }, ms);
    });
    return await Promise.race([pushed.then(() => true), timeout]);
  }

  it('改了状态的命令往下推一帧：等的人立刻醒，老客户端照旧收到自己那条回包', async () => {
    const pipe = await startPushPipe(() => Promise.resolve({ ok: true }));
    const stream = await openTaskMcpPushStream({
      path: pipe.path,
      token: 'test-token',
      taskId: 't1',
    });
    expect(stream).not.toBeNull();
    const bridge = await connectPipeBridge(pipe.path, null, 'test-token');
    try {
      // 老客户端：发命令、按 id 收自己的回包，多出来的推送帧不当回包。
      const reply = await bridge.sendCommand(ACCEPT);
      expect(reply).toEqual({ ok: true });
      expect(await wokeWithin(stream!.next(), 3000)).toBe(true);
      // 同一条连接接着发，回包照旧配得上（推送帧没有 id，不会顶掉应答）。
      expect(await bridge.sendCommand(ACCEPT)).toEqual({ ok: true });
    } finally {
      await bridge.close();
      stream!.close();
      await pipe.close();
    }
  });

  it('只读查询（查状态、按编号取）不推：等的人自己发的查询不会把自己叫醒', async () => {
    const pipe = await startPushPipe(() => Promise.resolve({}));
    const stream = await openTaskMcpPushStream({
      path: pipe.path,
      token: 'test-token',
      taskId: 't1',
    });
    const bridge = await connectPipeBridge(pipe.path, null, 'test-token');
    try {
      await bridge.sendCommand({
        pluginId: 'task-board',
        event: 'task-board/command',
        payload: { op: 'state', taskId: 't1' },
      });
      await bridge.sendCommand({
        pluginId: 'task-board',
        event: 'task-board/command',
        payload: { op: 'center', action: 'state', actor: { role: 'scheduler' } },
      });
      expect(await wokeWithin(stream!.next(), 300)).toBe(false);
    } finally {
      await bridge.close();
      stream!.close();
      await pipe.close();
    }
  });

  it('心跳、记进展不推：成员 30 秒一跳不把等的人频频叫醒', async () => {
    const pipe = await startPushPipe(() => Promise.resolve({ ok: true }));
    const stream = await openTaskMcpPushStream({ path: pipe.path, token: 'test-token' });
    const bridge = await connectPipeBridge(pipe.path, null, 'test-token');
    try {
      for (const action of ['heartbeat', 'renew']) {
        await bridge.sendCommand({
          pluginId: 'task-board',
          event: 'task-board/command',
          payload: { op: 'center', action, actor: { role: 'dispatcher' }, input: { taskId: 't1' } },
        });
      }
      expect(await wokeWithin(stream!.next(), 300)).toBe(false);
      // 真改了状态的照推。
      await bridge.sendCommand(ACCEPT);
      expect(await wokeWithin(stream!.next(), 3000)).toBe(true);
    } finally {
      await bridge.close();
      stream!.close();
      await pipe.close();
    }
  });

  it('推送帧带上任务中心的动作名', async () => {
    const hub = createTaskMcpPushHub();
    const frames: unknown[] = [];
    const off = hub.subscribe((frame) => frames.push(frame.payload));
    const pipe = await startPushPipe(() => Promise.resolve({ ok: true }), hub);
    const bridge = await connectPipeBridge(pipe.path, null, 'test-token');
    try {
      await bridge.sendCommand(ACCEPT);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(frames).toEqual([
        { pluginId: 'task-board', op: 'center', action: 'accept', taskId: 't1' },
      ]);
    } finally {
      off();
      await bridge.close();
      await pipe.close();
    }
  });

  it('推送认任务编号：等 t1 的人不被别的件的推送叫醒，自己那件变了才醒', async () => {
    const hub = createTaskMcpPushHub();
    const pipe = await startPushPipe(() => Promise.resolve({}), hub);
    const stream = await openTaskMcpPushStream({
      path: pipe.path,
      token: 'test-token',
      taskId: 't1',
    });
    try {
      hub.publish(TASK_MCP_PUSH_TASK_CHANGED, { taskId: 't2' });
      expect(await wokeWithin(stream!.next(), 300)).toBe(false);
      hub.publish(TASK_MCP_PUSH_TASK_CHANGED, { taskId: 't1' });
      expect(await wokeWithin(stream!.next(), 3000)).toBe(true);
    } finally {
      stream!.close();
      await pipe.close();
    }
  });

  it('派活通知经基座转推：member_failed 到管道订阅端，载荷按 t1286', async () => {
    const path = testPipePath();
    const bus = createFakeBus();
    const started = await startTaskMcpPipe({
      path,
      platform: 'win32',
      token: 'test-token',
      manifests,
      emit: () => undefined,
      events: bus,
    });
    expect(started.kind).toBe('started');
    if (started.kind !== 'started') return;

    const frames: { push: string; payload?: unknown }[] = [];
    const off = sharedTaskMcpPushHub().subscribe((frame) => {
      frames.push({ push: frame.push, payload: frame.payload });
    });
    const stream = await openTaskMcpPushStream({
      path,
      token: 'test-token',
      events: [TASK_MCP_PUSH_DISPATCH_NOTICE],
      taskId: 't1',
    });
    expect(stream).not.toBeNull();
    try {
      // 派活插件发的一条 member_failed 通知：带任务编号，基座照此转推。
      bus.emit('dispatch/notice', {
        type: 'dispatch/notice',
        pluginId: 'dispatch',
        kind: 'member_failed',
        message: '「补单测」Marvis这边出了错：起不来',
        taskId: 't1',
        at: 1700000000000,
      });
      expect(await wokeWithin(stream!.next(), 3000)).toBe(true);
      const pushed = frames.find((frame) => frame.push === TASK_MCP_PUSH_DISPATCH_NOTICE);
      expect(pushed).toBeDefined();
      expect(parseTaskMcpDispatchNoticePayload(pushed!.payload)).toEqual({
        kind: 'member_failed',
        status: 'info',
        message: '「补单测」Marvis这边出了错：起不来',
        taskId: 't1',
        at: 1700000000000,
      });
    } finally {
      off();
      stream!.close();
      await started.pipe.close();
    }
    expect(bus.count()).toBe(0);
  });

  it('订阅白名单放行 dispatch_notice：只等这类通知的人也会被叫醒', async () => {
    const hub = createTaskMcpPushHub();
    const pipe = await startPushPipe(() => Promise.resolve({}), hub);
    const stream = await openTaskMcpPushStream({
      path: pipe.path,
      token: 'test-token',
      events: [TASK_MCP_PUSH_DISPATCH_NOTICE],
    });
    expect(stream).not.toBeNull();
    try {
      hub.publish(TASK_MCP_PUSH_DISPATCH_NOTICE, {
        kind: 'task_center',
        status: 'info',
        message: '派活通知',
        taskId: 't1',
        at: 1700000000000,
      });
      expect(await wokeWithin(stream!.next(), 3000)).toBe(true);
    } finally {
      stream!.close();
      await pipe.close();
    }
  });

  it('派活通知载荷正例：五项齐全就照原样解析', () => {
    const payload = {
      kind: 'task_center',
      status: 'info',
      message: '派活通知',
      taskId: 't1',
      at: 1700000000000,
    };
    expect(parseTaskMcpDispatchNoticePayload(payload)).toEqual(payload);
  });

  it('派活通知载荷正例：缺 taskId 按空串收下', () => {
    expect(
      parseTaskMcpDispatchNoticePayload({
        kind: 'task_center',
        status: 'info',
        message: '派活通知',
        at: 1700000000000,
      }),
    ).toEqual({
      kind: 'task_center',
      status: 'info',
      message: '派活通知',
      taskId: '',
      at: 1700000000000,
    });
  });

  it('派活通知载荷反例：表外 kind 回 null', () => {
    expect(
      parseTaskMcpDispatchNoticePayload({
        kind: 'not_in_table',
        status: 'info',
        message: '派活通知',
        taskId: 't1',
        at: 1700000000000,
      }),
    ).toBeNull();
  });

  it('订阅写错了当场报出来；不支持推送的管道退回按间隔查（回 null）', async () => {
    const pipe = await startPushPipe(() => Promise.resolve({}));
    const socket = createConnection(pipe.path);
    socket.setEncoding('utf8');
    await new Promise<void>((resolve) => {
      socket.once('connect', () => {
        resolve();
      });
    });
    try {
      const lines: string[] = [];
      let buffer = '';
      const answered = new Promise<void>((resolve) => {
        socket.on('data', (chunk: string) => {
          buffer += chunk;
          const parts = buffer.split('\n');
          buffer = parts.pop() ?? '';
          for (const line of parts) {
            if (line.trim() === '') continue;
            lines.push(line);
            resolve();
          }
        });
      });
      socket.write(
        JSON.stringify({
          protocol: TASK_MCP_PROTOCOL,
          token: 'test-token',
          id: 'sub-1',
          subscribe: { events: ['task_added'] },
        }) + '\n',
      );
      await answered;
      const frame = readTaskMcpServerFrame(lines[0] ?? '');
      expect(frame).not.toBeNull();
      expect(frame).not.toHaveProperty('push');
      expect((frame as { ok: boolean; reason?: string }).ok).toBe(false);
      expect((frame as { reason?: string }).reason).toBe('bad-subscribe');
    } finally {
      socket.end();
      await pipe.close();
    }

    // 一条不回订阅回执的管道（老版本的风）：等一小会儿就退回按间隔查。
    const silent = createServer((socket) => {
      socket.on('data', () => undefined);
    });
    const silentPath = testPipePath();
    await new Promise<void>((resolve) => {
      silent.listen(silentPath, () => {
        resolve();
      });
    });
    try {
      expect(
        await openTaskMcpPushStream({
          path: silentPath,
          token: 'test-token',
          ackTimeoutMs: 200,
        }),
      ).toBeNull();
    } finally {
      await new Promise<void>((resolve) => {
        silent.close(() => {
          resolve();
        });
      });
    }
  });

  it('客户端按行分帧：无 id 的推送帧认得出，带 id 的回包和以前一样，坏行丢掉', () => {
    const push = readTaskMcpServerFrame(
      JSON.stringify({
        protocol: TASK_MCP_PROTOCOL,
        push: 'task_changed',
        payload: { taskId: 't1' },
      }),
    );
    expect(isTaskMcpPushFrame(push)).toBe(true);
    expect(push).toMatchObject({ push: 'task_changed', payload: { taskId: 't1' } });

    const reply = readTaskMcpServerFrame(
      JSON.stringify({ protocol: TASK_MCP_PROTOCOL, id: 'pipe-1', ok: true, result: { a: 1 } }),
    );
    expect(reply).toMatchObject({ id: 'pipe-1', ok: true, result: { a: 1 } });

    expect(readTaskMcpServerFrame('不是 JSON')).toBeNull();
    // 带 id 又有 push 的不算推送：照旧当回包，免得分不清。
    expect(
      isTaskMcpPushFrame({ protocol: TASK_MCP_PROTOCOL, id: 'pipe-1', push: 'task_changed' }),
    ).toBe(false);
    expect(
      readTaskMcpServerFrame(JSON.stringify({ protocol: TASK_MCP_PROTOCOL, id: '' })),
    ).toBeNull();
  });
});

describe('一批一起等：task_wait_batch 挂在基座管道上', () => {
  interface BatchToolResult {
    isError: boolean;
    content: { type: string; text: string }[];
  }

  /** 基座里那条假通道：只答任务中心状态，这批活到哪了由测试给。 */
  function createBatchChannel(bus: FakeBus, state: Record<string, unknown>) {
    return {
      emit: (event: string): void => {
        if (event !== 'task-board/command') return;
        bus.emit('task-board/state', { type: 'task-board/state', pluginId: 'task-board', state });
      },
    };
  }

  /** 任务中心整份状态：每件活到哪了、有没有未决决策门都写在这里。 */
  function boardState(
    tasks: Record<string, unknown>[],
    decisions: Record<string, unknown>[] = [],
  ): Record<string, unknown> {
    return {
      tasks: [],
      decisions,
      logs: [],
      usageByGroup: [],
      center: { paused: false, tasks, lastResult: null },
    };
  }

  /** 工具交回的 JSON：text 就是命令行 --batch 打出来的那份清单。 */
  function valueOf(result: BatchToolResult): Record<string, unknown> {
    return JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown>;
  }

  /** 起一条真管道当基座，MCP 服务的 sendCommand 走它；单测不去订阅本机管道推送。 */
  async function withBatchServer(
    state: Record<string, unknown>,
    run: (context: {
      call: (args: Record<string, unknown>) => Promise<BatchToolResult>;
      listed: () => Promise<string[]>;
    }) => Promise<void>,
  ): Promise<void> {
    const path = testPipePath();
    const bus = createFakeBus();
    const channel = createBatchChannel(bus, state);
    const started = await startTaskMcpPipe({
      path,
      platform: 'win32',
      token: 'test-token',
      manifests,
      emit: channel.emit,
      events: bus,
    });
    expect(started.kind).toBe('started');
    if (started.kind !== 'started') return;
    const bridge = await connectPipeBridge(path, null, 'test-token');
    try {
      const server = createMcpServer({
        sendCommand: (command: Record<string, unknown>) => bridge.sendCommand(command),
        pushStream: false,
      });
      await server.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18' },
      });
      await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const call = async (args: Record<string, unknown>): Promise<BatchToolResult> => {
        const reply = (await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'task_wait_batch', arguments: args },
        })) as { result: BatchToolResult };
        return reply.result;
      };
      const listed = async (): Promise<string[]> => {
        const reply = (await server.handleMessage({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/list',
        })) as { result: { tools: { name: string }[] } };
        return reply.result.tools.map((tool) => tool.name);
      };
      await run({ call, listed });
    } finally {
      await bridge.close();
      await started.pipe.close();
    }
  }

  it('这一批都交回了才回来：清单里带每件的状态、提交号和交回路径', async () => {
    await withBatchServer(
      boardState([
        {
          id: 't1',
          title: '改管道',
          status: 'accepted',
          submission: { commit: 'abc1234' },
          workspace: { path: 'C:/工作副本/风' },
        },
        { id: 't2', title: '补单测', status: 'done', submission: { commit: 'def5678' } },
      ]),
      async ({ call, listed }) => {
        // 单件的 task_wait 照旧在，一批的接在它后面。
        expect(await listed()).toEqual(expect.arrayContaining(['task_wait', 'task_wait_batch']));
        // 同一件写两遍只等一次。
        const result = await call({ taskIds: ['t1', 't2', 't1'] });
        const value = valueOf(result);
        expect(result.isError).toBe(false);
        expect(value).toMatchObject({ returned: true, code: 0, verdict: 'all_returned' });
        expect(value['taskIds']).toEqual(['t1', 't2']);
        const text = String(value['text']);
        expect(text).toContain('这一批 2 件都交回了');
        expect(text).toContain('t1：已交回');
        expect(text).toContain('提交号：abc1234');
        expect(text).toContain('交回路径：C:/工作副本/风');
      },
    );
  }, 30_000);

  it('有未决决策门就当场回来：带上要你拍板的那件和问题', async () => {
    await withBatchServer(
      boardState(
        [
          { id: 't1', title: '改管道', status: 'claimed' },
          { id: 't2', title: '补单测', status: 'claimed' },
        ],
        [
          {
            id: 'd1',
            taskId: 't1',
            question: '要不要删库',
            status: 'open',
            options: [],
            selectedOptionId: null,
            createdAt: Date.now(),
            submittable: false,
          },
        ],
      ),
      async ({ call }) => {
        const result = await call({ taskIds: ['t1', 't2'], maxMinutes: 1 });
        const value = valueOf(result);
        expect(result.isError).toBe(false);
        expect(value).toMatchObject({
          returned: false,
          code: 3,
          verdict: 'decision',
          taskId: 't1',
          decisionId: 'd1',
          question: '要不要删库',
        });
        expect(String(value['text'])).toContain('有未决决策门要你拍板：任务 t1（要不要删库）');
      },
    );
  }, 30_000);

  it('处理不了的失败（失败到最终）也回来：说清哪件、为什么', async () => {
    await withBatchServer(
      boardState([
        { id: 't1', title: '改管道', status: 'accepted', submission: { commit: 'abc1234' } },
        { id: 't2', title: '出包', status: 'failed', failureReason: '测试挂了' },
      ]),
      async ({ call }) => {
        const result = await call({ taskIds: ['t1', 't2'], maxMinutes: 1 });
        const value = valueOf(result);
        expect(result.isError).toBe(true);
        expect(value).toMatchObject({ returned: false, code: 1, verdict: 'failed', taskId: 't2' });
        const text = String(value['text']);
        expect(text).toContain('有件失败到最终，不用再等：任务 t2');
        expect(text).toContain('t2：失败到最终');
        expect(text).toContain('说明：测试挂了');
      },
    );
  }, 30_000);
});

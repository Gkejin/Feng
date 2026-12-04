import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { taskMcpPipeName, type BaseRuntimeAddress, type PluginManifest } from '@feng/contracts';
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

    it('管道由基座开：MCP 客户端连上列出任务；同名管道被别的数据文件夹占着时以 0 退出并记一行', async () => {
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
      expect(await second.exited).toBe(0);
      expect(second.text()).toContain('已有后台在用这个管道');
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

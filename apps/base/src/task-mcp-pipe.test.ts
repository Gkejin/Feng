import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { taskMcpPipeName, type PluginManifest } from '@feng/contracts';
import { startTaskMcpPipe } from './task-mcp-pipe';

const serverUrl = new URL('../../../plugins/dispatch/mcp/server.mjs', import.meta.url).href;
const { connectPipeBridge } = (await import(serverUrl)) as unknown as {
  connectPipeBridge: (
    path: string,
    onclose: null,
    token?: string,
  ) => Promise<{
    close: () => Promise<void>;
    send: (command: Record<string, unknown>) => Promise<unknown>;
  }>;
};

interface FakeBus {
  on(event: string, listener: (payload: unknown) => void): () => void;
  emit(event: string, payload: Record<string, unknown>): void;
}

function fakeBus(): FakeBus {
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
  };
}

const STATE = {
  type: 'task-board/state',
  pluginId: 'task-board',
  state: {
    tasks: [],
    decisions: [],
    logs: [],
    usageByGroup: [],
    center: { paused: false, tasks: [{ id: 't1', title: '清单' }], lastResult: null },
  },
};

const TOKEN = 'a'.repeat(64);
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const COMMAND = {
  type: 'plugin:event',
  pluginId: 'task-board',
  event: 'task-board/command',
  payload: { op: 'state' },
};

/** 令牌对了才执行，不对就回「令牌不对」并断开。 */
describe('基座管道的请求令牌', () => {
  it('令牌对了能拿到任务清单', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-pipe-token-'));
    tempDirs.push(dir);
    const bus = fakeBus();
    const started = await startTaskMcpPipe({
      path: taskMcpPipeName('pipe-token-ok-' + Date.now() + '-' + Math.random()),
      token: TOKEN,
      platform: 'win32',
      manifests: () => [{ id: 'task-board' } as unknown as PluginManifest],
      emit: (_event, payload) => bus.emit('task-board/state', { ...STATE, payload }),
      events: bus,
    });
    expect(started.kind).toBe('started');
    if (started.kind !== 'started') return;
    const bridge = await connectPipeBridge(started.pipe.path, null, TOKEN);
    try {
      const result = await bridge.send(COMMAND);
      expect(result).toMatchObject({ states: { 'task-board/state': STATE } });
    } finally {
      await bridge.close();
      await started.pipe.close();
    }
  });

  it('令牌不对回「令牌不对」并断开，命令不执行', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-pipe-token-bad-'));
    tempDirs.push(dir);
    const bus = fakeBus();
    let executed = 0;
    const started = await startTaskMcpPipe({
      path: taskMcpPipeName('pipe-token-bad-' + Date.now() + '-' + Math.random()),
      token: TOKEN,
      platform: 'win32',
      manifests: () => [{ id: 'task-board' } as unknown as PluginManifest],
      emit: () => {
        executed += 1;
      },
      events: bus,
    });
    expect(started.kind).toBe('started');
    if (started.kind !== 'started') return;
    const bridge = await connectPipeBridge(started.pipe.path, null, 'wrong-token');
    try {
      await expect(bridge.send(COMMAND)).rejects.toThrow('令牌不对');
      expect(executed).toBe(0);
      // 服务端断开后，后面的请求也发不出去。
      await expect(bridge.send(COMMAND)).rejects.toThrow(/管道断了|closed|关闭/);
    } finally {
      try {
        await bridge.close();
      } catch {
        // 服务端已经断开。
      }
      await started.pipe.close();
    }
  });
});

const SEARCH = { type: 'knowledge', op: 'search', question: '触发器怎么写' };

/** 查知识库：基座不自己答，转给资料库插件，回执按 requestId 认领。 */
describe('基座管道的资料库命令', () => {
  it('知识库命令经插件回执拿到结果', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-pipe-knowledge-ok-'));
    tempDirs.push(dir);
    const bus = fakeBus();
    const started = await startTaskMcpPipe({
      path: taskMcpPipeName('pipe-knowledge-ok-' + Date.now() + '-' + Math.random()),
      token: TOKEN,
      platform: 'win32',
      manifests: () => [{ id: 'knowledge' } as unknown as PluginManifest],
      // 插件回执是异步的：隔一会儿才发带 requestId 的 knowledge/state。
      emit: (event, payload) => {
        if (event !== 'knowledge/command') return;
        setTimeout(() => {
          bus.emit('knowledge/state', {
            type: 'knowledge/state',
            pluginId: 'knowledge',
            op: 'mcp',
            ok: true,
            result: { notes: [{ file: 'a.md', line: 3 }] },
            requestId: payload['requestId'],
          });
        }, 5);
      },
      events: bus,
    });
    expect(started.kind).toBe('started');
    if (started.kind !== 'started') return;
    const bridge = await connectPipeBridge(started.pipe.path, null, TOKEN);
    try {
      const result = await bridge.send(SEARCH);
      expect(result).toEqual({ notes: [{ file: 'a.md', line: 3 }] });
    } finally {
      await bridge.close();
      await started.pipe.close();
    }
  });

  it('资料库插件没开时报「资料库插件没开」', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-pipe-knowledge-off-'));
    tempDirs.push(dir);
    const bus = fakeBus();
    const started = await startTaskMcpPipe({
      path: taskMcpPipeName('pipe-knowledge-off-' + Date.now() + '-' + Math.random()),
      token: TOKEN,
      platform: 'win32',
      manifests: () => [{ id: 'task-board' } as unknown as PluginManifest],
      emit: () => {
        throw new Error('插件没开时不该往总线上发命令');
      },
      events: bus,
    });
    expect(started.kind).toBe('started');
    if (started.kind !== 'started') return;
    const bridge = await connectPipeBridge(started.pipe.path, null, TOKEN);
    try {
      await expect(bridge.send(SEARCH)).rejects.toThrow('资料库插件没开：在设置的插件里打开它');
    } finally {
      await bridge.close();
      await started.pipe.close();
    }
  });

  it('等不到回执就报超时', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-pipe-knowledge-timeout-'));
    tempDirs.push(dir);
    const bus = fakeBus();
    const started = await startTaskMcpPipe({
      path: taskMcpPipeName('pipe-knowledge-timeout-' + Date.now() + '-' + Math.random()),
      token: TOKEN,
      platform: 'win32',
      manifests: () => [{ id: 'knowledge' } as unknown as PluginManifest],
      // 插件收了命令但一直不回执。
      emit: () => undefined,
      events: bus,
      knowledgeTimeoutMs: 120,
    });
    expect(started.kind).toBe('started');
    if (started.kind !== 'started') return;
    const bridge = await connectPipeBridge(started.pipe.path, null, TOKEN);
    try {
      await expect(bridge.send(SEARCH)).rejects.toThrow(/超时/);
    } finally {
      await bridge.close();
      await started.pipe.close();
    }
  });
});

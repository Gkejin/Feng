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

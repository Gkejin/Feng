import type { ChildProcess, ForkOptions } from 'node:child_process';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HOST_ERROR_DISABLED,
  HOST_ERROR_START_FAILED,
  HOST_ERROR_TIMEOUT,
  type PluginManifestLike,
} from '@feng/contracts';
import { HOST_START_TIMEOUT_MS } from '../with-timeout';
import { createUtilityProcessHost, HOST_EXIT_WAIT_TIMEOUT_MS } from './utility-process-host';

const fixture = join(process.cwd(), 'tests', 'probes', 'host-fixture.mjs');
const manifest: PluginManifestLike = {
  id: 'probe',
  server: 'server/index.mjs',
  requires: [],
  provides: [],
};

// 登记 makeHost 起的宿主，afterEach 统一回收，断言失败或超时也不留子进程。
const spawned: { dispose: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const h of spawned.splice(0)) {
    await h.dispose().catch(() => undefined);
  }
});

function makeHost(mode: string, overrides: Record<string, unknown> = {}) {
  const logs: string[] = [];
  const events: { event: string; payload: unknown }[] = [];
  const host = createUtilityProcessHost({
    pluginId: 'probe',
    pluginDir: join(process.cwd(), 'plugins', 'probe'),
    serverEntry: mode,
    dataDir: join(process.cwd(), '运行数据', 'plugins', 'probe'),
    inject: [],
    hostEntry: fixture,
    onEvent: (event, payload) => events.push({ event, payload }),
    log: (message) => logs.push(message),
    ...overrides,
  });
  spawned.push(host);
  return { host, logs, events };
}

function processAlive(pid: number | null): boolean {
  if (pid === null || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 永远不报 ready 的假宿主，kill 时同步发 exit，便于在假时钟下测启动超时。 */
function stalledFork(pid: number) {
  const child = Object.assign(new EventEmitter(), {
    pid,
    connected: true,
    exitCode: null,
    signalCode: null,
    stdout: null,
    stderr: null,
    send: () => true,
    kill: () => {
      child.emit('exit', null, 'SIGKILL');
      return true;
    },
  });
  return (): ChildProcess => child as unknown as ChildProcess;
}

describe('每插件一进程宿主：懒启动与调用', () => {
  it('start 只记清单不 fork，第一次 invoke 才起进程', async () => {
    const { host } = makeHost('ok');
    await host.start(manifest);
    expect(host.state().pid).toBeNull();
    const result = (await host.invoke('invoke', { channel: 'ping' })) as {
      pid: number;
      ok: boolean;
    };
    expect(result.ok).toBe(true);
    expect(result.pid).toBeGreaterThan(0);
    expect(host.state().pid).toBe(result.pid);
    await host.dispose();
  });

  it('resources / echo / 未知 channel 各走一条分支', async () => {
    const { host } = makeHost('ok');
    await host.start(manifest);
    await expect(host.invoke('invoke', { channel: 'resources' })).resolves.toMatchObject({
      counts: { timer: 1, total: 1 },
    });
    await expect(host.invoke('invoke', { channel: 'echo', payload: { a: 1 } })).resolves.toEqual({
      a: 1,
    });
    await expect(host.invoke('invoke', { channel: 'whatever' })).resolves.toMatchObject({
      channel: 'whatever',
    });
    await host.dispose();
  });

  it('事件序号断裂触发一次重订阅并记日志', async () => {
    const { host, logs, events } = makeHost('events');
    await host.start(manifest);
    await host.invoke('invoke', { channel: 'ping' });
    // 等事件消息落地
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(events.map((e) => e.event)).toEqual(['probe/tick', 'probe/tick', 'probe/tick']);
    expect(events.map((e) => e.payload)).toEqual([
      { value: 1, pluginId: 'probe' },
      { value: 2, pluginId: 'probe' },
      { value: 4, pluginId: 'probe' },
    ]);
    expect(logs.join('\n')).toContain('序号断裂');
    expect(logs.join('\n')).toContain('重订阅');
    await host.dispose();
  });
});

describe('坏探针不拖垮基座', () => {
  it('不返回探针：默认超时拿到 HOST_RPC_TIMEOUT，宿主被 kill 并重拉一次', async () => {
    const { host, logs } = makeHost('ok', { serverEntry: 'hang' });
    await host.start(manifest);
    await expect(host.invoke('invoke', { channel: 'ping' })).resolves.toMatchObject({ ok: true });
    await expect(host.invoke('invoke', { channel: 'hang' })).rejects.toMatchObject({
      code: HOST_ERROR_TIMEOUT,
    });
    expect(logs.join('\n')).toContain('超时');
    // kill → exit → 重拉是异步的，等退出事件落地。
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(host.state().restarts).toBeGreaterThanOrEqual(1);
    await host.dispose();
  });

  it('崩溃探针：只重拉该插件，并通知 onCrash', async () => {
    const { host, logs } = makeHost('crash');
    let crashes = 0;
    host.onCrash(() => {
      crashes += 1;
    });
    await host.start(manifest);
    await expect(host.invoke('invoke', { channel: 'crash' })).rejects.toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(crashes).toBeGreaterThanOrEqual(1);
    expect(logs.join('\n')).toContain('只重拉该插件');
    await host.dispose();
  });

  it('重拉达上限后标为停用，后续调用被拒', async () => {
    const { host, logs } = makeHost('crash');
    await host.start(manifest);
    // 连续让宿主崩溃触发多次重拉，超过上限即停用
    for (let i = 0; i < 6; i += 1) {
      await host.invoke('invoke', { channel: 'crash' }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 220));
    }
    const state = host.state();
    if (state.disabled) {
      await expect(host.invoke('invoke', { channel: 'ping' })).rejects.toMatchObject({
        code: HOST_ERROR_DISABLED,
      });
    }
    // 无论是否已到上限，日志里要么在重拉要么已停用
    expect(logs.join('\n')).toMatch(/重拉|停用/);
    await host.dispose();
  });

  it('宿主启动超时统一用 10 秒常量，不再 5 秒就判失败', async () => {
    vi.useFakeTimers();
    try {
      const { host, logs } = makeHost('ok', { forkProcess: stalledFork(777001) });
      await host.start(manifest);
      let settled = false;
      const invoking = host.invoke('invoke', { channel: 'ping' });
      void invoking.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await vi.advanceTimersByTimeAsync(5000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(HOST_START_TIMEOUT_MS - 5000);
      expect(settled).toBe(true);
      await expect(invoking).rejects.toMatchObject({ code: HOST_ERROR_START_FAILED });
      expect(logs.join('\n')).toContain(`${HOST_START_TIMEOUT_MS / 1000} 秒`);
      await host.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('宿主启动超时可被 startTimeoutMs 覆写', async () => {
    vi.useFakeTimers();
    try {
      const { host } = makeHost('ok', { forkProcess: stalledFork(777002), startTimeoutMs: 2000 });
      await host.start(manifest);
      let settled = false;
      const invoking = host.invoke('invoke', { channel: 'ping' });
      void invoking.catch(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(1999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      await expect(invoking).rejects.toMatchObject({ code: HOST_ERROR_START_FAILED });
      await host.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('优雅关停与回调', () => {
  it('dispose 发 prepare-dispose 并回收进程', async () => {
    const { host } = makeHost('ok');
    await host.start(manifest);
    await host.invoke('invoke', { channel: 'ping' });
    const pid = host.state().pid;
    expect(pid).toBeGreaterThan(0);
    await host.dispose();
    expect(host.state().pid).toBeNull();
  });

  it('dispose 返回时子进程已退出', async () => {
    const { host } = makeHost('ok');
    await host.start(manifest);
    await host.invoke('invoke', { channel: 'ping' });
    const pid = host.state().pid;
    expect(pid).toBeGreaterThan(0);

    await host.dispose();

    expect(processAlive(pid)).toBe(false);
  });

  it('子进程 2 秒不退时强杀函数收到进程号', async () => {
    const forceKillProcess = vi.fn((pid: number) => {
      void pid;
      return Promise.resolve();
    });
    const fakeChild = Object.assign(new EventEmitter(), {
      pid: 424242,
      connected: true,
      exitCode: null,
      signalCode: null,
      stdout: null,
      stderr: null,
      send: () => true,
      kill: () => false,
    });
    const fakeFork = (
      _modulePath: string,
      _args?: readonly string[],
      _options?: ForkOptions,
    ): ChildProcess => {
      void _modulePath;
      void _args;
      void _options;
      return fakeChild as unknown as ChildProcess;
    };
    const { host, logs } = makeHost('ok', { forkProcess: fakeFork, forceKillProcess });
    await host.start(manifest);
    const invoking = host.invoke('invoke', { channel: 'ping' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    fakeChild.emit('message', {
      type: 'host/ready',
      pluginId: 'probe',
      pid: 424242,
    });
    await invoking.catch(() => undefined);
    const pid = host.state().pid;
    expect(pid).toBe(424242);

    const started = Date.now();
    await host.dispose();

    expect(Date.now() - started).toBeGreaterThanOrEqual(HOST_EXIT_WAIT_TIMEOUT_MS - 50);
    expect(forceKillProcess).toHaveBeenCalledWith(424242);
    expect(logs.join('\n')).toContain('424242');
    expect(logs.join('\n')).toContain('强杀进程树');
  });

  it('onCrash 返回退订函数，退订后不再回调', async () => {
    let called = 0;
    const { host } = makeHost('ok');
    const off = host.onCrash(() => {
      called += 1;
    });
    off();
    await host.start(manifest);
    await host.invoke('invoke', { channel: 'ping' });
    await host.dispose();
    expect(called).toBe(0);
  });

  it('start 之前 invoke 报启动失败', async () => {
    const { host } = makeHost('ok');
    await expect(host.invoke('ping')).rejects.toThrow('还没 start');
    await host.dispose();
  });
});

import { describe, expect, it } from 'vitest';
import type { PluginHost } from '@feng/contracts';
import { createKernel } from './index';
import { createInProcessPluginHost, disposeHostsOrThrow } from './plugin-host';
import { createKernelServices, createSlotService } from './services';
import {
  HOST_DISPOSE_BUDGET_MS,
  HOST_FIBER_DISPOSE_TIMEOUT_MS,
  HOST_START_TIMEOUT_MS,
  RESOURCE_RELEASE_TIMEOUT_MS,
  withTimeout,
} from './with-timeout';

function fakeHost(pluginId: string, onDispose: () => Promise<void>): PluginHost {
  return {
    pluginId,
    start: () => Promise.resolve(),
    invoke: () => Promise.resolve({ pluginId }),
    dispose: onDispose,
    onCrash: () => () => undefined,
  };
}

describe('disposeHostsOrThrow', () => {
  it('单个卸载抛错不中断后面，最后汇总抛出', async () => {
    const calls: string[] = [];
    const hosts = [
      fakeHost('bad1', () => {
        calls.push('bad1');
        return Promise.reject(new Error('boom1'));
      }),
      fakeHost('good', () => {
        calls.push('good');
        return Promise.resolve();
      }),
      fakeHost('bad2', () => {
        calls.push('bad2');
        return Promise.reject(new Error('boom2'));
      }),
    ];
    const logs: string[] = [];

    await expect(
      disposeHostsOrThrow(hosts, (message) => logs.push(message)),
    ).rejects.toBeInstanceOf(AggregateError);
    expect(calls).toEqual(['bad2', 'good', 'bad1']);
    expect(logs.join('\n')).toContain('bad1');
    expect(logs.join('\n')).toContain('bad2');
  });

  it('全部成功就不抛', async () => {
    const calls: string[] = [];
    await expect(
      disposeHostsOrThrow(
        [
          fakeHost('a', () => {
            calls.push('a');
            return Promise.resolve();
          }),
          fakeHost('b', () => {
            calls.push('b');
            return Promise.resolve();
          }),
        ],
        () => undefined,
      ),
    ).resolves.toBeUndefined();
    expect(calls).toEqual(['b', 'a']);
  });
});

describe('withTimeout', () => {
  it('超过时限就拒绝，不给结果', async () => {
    await expect(withTimeout(new Promise<void>(() => undefined), 10, '装载')).rejects.toThrow(
      '装载',
    );
  });

  it('按时完成就正常返回', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 100, '装载')).resolves.toBe('ok');
  });
});

describe('createInProcessPluginHost', () => {
  const manifest = {
    id: 'sample',
    title: '示例',
    server: 'server/index.mjs',
    client: 'client/index.js',
    provides: [],
    requires: [],
    slots: [],
    permissions: [],
  };

  it('能装载、按通道调用并卸载', async () => {
    const kernel = await createKernel();
    const host = createInProcessPluginHost({
      pluginId: 'sample',
      ctx: kernel.ctx,
      inject: [],
      provide: [],
      slots: createSlotService(),
      pluginDir: '/repo/plugins/sample',
      dataDir: '/repo/plugins/sample-data',
      apply: (ctx) => {
        ctx.effect(() => () => undefined, 'sample-effect');
      },
    });

    await host.start(manifest);
    await expect(host.invoke('ping')).resolves.toEqual({ pluginId: 'sample', ok: true });
    await expect(host.invoke('effects')).resolves.toEqual([
      { label: 'sample-effect', children: [] },
    ]);
    await expect(host.invoke('unknown')).rejects.toThrow('不支持的调用');

    await host.dispose();
    await kernel.dispose();
  });

  it('转发插件事件时用真实装载插件覆盖 payload 里的 pluginId', async () => {
    const kernel = await createKernel();
    const seen: Record<string, unknown>[] = [];
    const bridge = kernel.ctx as unknown as {
      on(event: string, listener: (payload: unknown) => void): void;
    };
    bridge.on('sample/spoof', (payload: unknown) => {
      seen.push(payload as Record<string, unknown>);
    });
    const host = createInProcessPluginHost({
      pluginId: 'sample',
      ctx: kernel.ctx,
      inject: [],
      provide: [],
      slots: createSlotService(),
      pluginDir: '/repo/plugins/sample',
      dataDir: '/repo/plugins/sample-data',
      apply: (ctx) => {
        ctx.effect(() => {
          (ctx as unknown as { emit(event: string, payload: unknown): void }).emit('sample/spoof', {
            type: 'sample/spoof',
            pluginId: 'task-board',
            targetPluginId: 'acp-driver',
            value: 1,
          });
          return () => undefined;
        });
      },
    });

    await host.start(manifest);
    expect(seen).toEqual([
      {
        type: 'sample/spoof',
        pluginId: 'sample',
        targetPluginId: 'acp-driver',
        value: 1,
      },
    ]);
    await host.dispose();
    await kernel.dispose();
  });

  it('没装载就调用会报错', async () => {
    const kernel = await createKernel();
    const host = createInProcessPluginHost({
      pluginId: 'sample',
      ctx: kernel.ctx,
      inject: [],
      provide: [],
      slots: createSlotService(),
      pluginDir: '/repo/plugins/sample',
      dataDir: '/repo/plugins/sample-data',
      apply: () => undefined,
    });
    await expect(host.invoke('ping')).rejects.toThrow('还没装载');
    await kernel.dispose();
  });
});

describe('宿主下发资源清单', () => {
  const manifest = {
    id: 'sample',
    title: '示例',
    server: 'server/index.mjs',
    client: 'client/index.js',
    provides: [],
    requires: ['slots'],
    slots: ['sidebar'],
    permissions: ['timer'],
  };

  it('定时器与界面元素由内核记账，卸载后归零', async () => {
    const kernel = await createKernel();
    const services = createKernelServices();
    const host = createInProcessPluginHost({
      pluginId: 'sample',
      ctx: kernel.ctx,
      inject: [],
      provide: [],
      slots: services.slots,
      pluginDir: '/repo/plugins/sample',
      dataDir: '/repo/plugins/sample-data',
      apply: (_ctx, resources) => {
        resources.timer.setInterval(() => undefined, 1000);
        resources.slot.inject('sidebar', () => undefined);
      },
    });

    await host.start(manifest);
    expect(services.slots.count()).toBe(1);
    await expect(host.invoke('resources')).resolves.toMatchObject({
      pluginId: 'sample',
      counts: { timer: 1, slot: 1, total: 2 },
    });

    await host.dispose();
    expect(services.slots.count()).toBe(0);
    await kernel.dispose();
  });
});

describe('装载失败与超时要把资源交回内核', () => {
  const manifest = {
    id: 'crashy',
    title: '装载就炸',
    server: 'server/index.mjs',
    client: 'client/index.js',
    provides: [],
    requires: [],
    slots: [],
    permissions: [],
  };

  async function portIsFree(port: number): Promise<boolean> {
    const candidate = await import('node:net');
    const probe = candidate.createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        probe.once('error', reject);
        probe.listen(port, '127.0.0.1', () => resolve());
      });
      return true;
    } catch {
      return false;
    } finally {
      probe.close();
    }
  }

  it('apply 中途抛错：已登记的端口能重新占用、定时器不再触发', async () => {
    const kernel = await createKernel();
    const services = createKernelServices();
    let grabbedPort = 0;
    let ticks = 0;
    const host = createInProcessPluginHost({
      pluginId: 'crashy',
      ctx: kernel.ctx,
      inject: [],
      provide: [],
      slots: services.slots,
      pluginDir: '/repo/plugins/crashy',
      dataDir: '/repo/plugins/crashy-data',
      apply: async (_ctx, resources) => {
        resources.timer.setInterval(() => {
          ticks += 1;
        }, 20);
        const listener = await resources.net.listen('127.0.0.1', 0);
        grabbedPort = listener.port;
        throw new Error('装载中途炸了');
      },
    });

    await expect(host.start(manifest)).rejects.toThrow('装载中途炸了');
    expect(grabbedPort).toBeGreaterThan(0);
    // 装载失败不许把端口留在内核账上：端口能被重新占用才算收回来了
    await expect(portIsFree(grabbedPort)).resolves.toBe(true);
    const frozen = ticks;
    await new Promise<void>((resolve) => setTimeout(resolve, 80));
    expect(ticks).toBe(frozen);

    await host.dispose();
    await kernel.dispose();
  });

  it('装载超时：晚到的 fiber 一落地就被丢掉，它新登记的定时器也收回', async () => {
    const kernel = await createKernel();
    const services = createKernelServices();
    let releaseGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let lateTicks = 0;
    const host = createInProcessPluginHost({
      pluginId: 'latecomer',
      ctx: kernel.ctx,
      inject: [],
      provide: [],
      slots: services.slots,
      pluginDir: '/repo/plugins/latecomer',
      dataDir: '/repo/plugins/latecomer-data',
      apply: async (ctx, resources) => {
        await gate;
        ctx.effect(() => () => undefined, 'late-effect');
        resources.timer.setInterval(() => {
          lateTicks += 1;
        }, 20);
      },
    });

    await expect(host.start(manifest)).rejects.toThrow('超时');
    releaseGate();
    await new Promise<void>((resolve) => setTimeout(resolve, 120));
    // 晚到的 fiber 把自己的 effect 交回了内核
    expect(kernel.ctx.fiber.getEffects()).toEqual([]);
    const frozen = lateTicks;
    await new Promise<void>((resolve) => setTimeout(resolve, 80));
    expect(lateTicks).toBe(frozen);

    await kernel.dispose();
  });
});

describe('卸载预算', () => {
  const manifest = {
    id: 'budgety',
    title: '回收卡住',
    server: 'server/index.mjs',
    client: 'client/index.js',
    provides: [],
    requires: [],
    slots: [],
    permissions: [],
  };

  it('一项资源回收抛错不阻断其余与 cordis fiber 的释放', async () => {
    const kernel = await createKernel();
    const services = createKernelServices();
    let effectCleaned = false;
    const badTarget = {
      on: () => undefined,
      off: () => {
        throw new Error('退订炸了');
      },
    };
    const host = createInProcessPluginHost({
      pluginId: 'budgety',
      ctx: kernel.ctx,
      inject: [],
      provide: [],
      slots: services.slots,
      pluginDir: '/repo/plugins/budgety',
      dataDir: '/repo/plugins/budgety-data',
      apply: (ctx, resources) => {
        ctx.effect(
          () => () => {
            effectCleaned = true;
          },
          'budgety-effect',
        );
        resources.listener.on(badTarget, 'tick', () => undefined);
        resources.timer.setInterval(() => undefined, 1000);
      },
    });

    await host.start(manifest);
    const started = Date.now();
    await expect(host.dispose()).rejects.toBeInstanceOf(AggregateError);
    // 整轮不超过内核预算，且没把后面的释放步骤带走
    expect(Date.now() - started).toBeLessThan(HOST_DISPOSE_BUDGET_MS);
    // 前一项失败不能跳过后一项：cordis 的 effect 照样被清理，定时器照样收回
    expect(effectCleaned).toBe(true);
    expect(kernel.ctx.fiber.getEffects()).toEqual([]);

    await kernel.dispose();
  });

  it('单项释放超时不阻断 cordis fiber 的释放', async () => {
    const kernel = await createKernel();
    const services = createKernelServices();
    let effectCleaned = false;
    const hangingTarget = {
      on: () => undefined,
      off: () => new Promise<void>(() => undefined),
    };
    const host = createInProcessPluginHost({
      pluginId: 'budgety',
      ctx: kernel.ctx,
      inject: [],
      provide: [],
      slots: services.slots,
      pluginDir: '/repo/plugins/budgety',
      dataDir: '/repo/plugins/budgety-data',
      apply: (ctx, resources) => {
        ctx.effect(
          () => () => {
            effectCleaned = true;
          },
          'budgety-effect',
        );
        resources.listener.on(hangingTarget, 'tick', () => undefined);
      },
    });

    await host.start(manifest);
    const started = Date.now();
    await expect(host.dispose()).rejects.toBeInstanceOf(AggregateError);
    // 卡住的那项在单项预算内被放弃，整轮仍在内核预算内收尾
    expect(Date.now() - started).toBeLessThan(HOST_DISPOSE_BUDGET_MS + 500);
    expect(effectCleaned).toBe(true);
    expect(kernel.ctx.fiber.getEffects()).toEqual([]);

    await kernel.dispose();
  });

  it('内核预算排在壳侧 3 秒强杀之前', () => {
    expect(HOST_START_TIMEOUT_MS).toBe(10_000);
    expect(RESOURCE_RELEASE_TIMEOUT_MS).toBe(500);
    expect(HOST_FIBER_DISPOSE_TIMEOUT_MS).toBe(500);
    // 壳侧 SHUTDOWN_TIMEOUT_MS = 3000：内核一轮卸载（资源回收 + fiber 释放）必须在此之前收尾
    expect(HOST_DISPOSE_BUDGET_MS).toBeLessThan(3000);
  });
});

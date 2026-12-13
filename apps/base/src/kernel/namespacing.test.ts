import { describe, expect, it } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { PluginResources } from '@feng/contracts';
import { createKernel } from './index';
import { createInProcessPluginHost } from './plugin-host';
import { createKernelServices } from './services';

function manifestFor(id: string) {
  return {
    id,
    title: id,
    server: 'server/index.mjs',
    client: 'client/index.js',
    provides: ['data'],
    requires: [],
    slots: ['sidebar'],
    permissions: [],
  };
}

function readService(ctx: Context, name: string): unknown {
  return (ctx as unknown as Record<string, unknown>)[name];
}

describe('服务命名空间', () => {
  it('两个插件提供同名服务时各自加前缀，互不覆盖', async () => {
    const kernel = await createKernel();
    const services = createKernelServices();
    const hostA = createInProcessPluginHost({
      pluginId: 'plugin-a',
      ctx: kernel.ctx,
      inject: [],
      provide: ['data'],
      slots: services.slots,
      pluginDir: `/repo/plugins/${'plugin'}`,
      dataDir: `/repo/plugins/${'plugin'}-data`,
      apply: (_ctx, resources: PluginResources) => {
        resources.provide('data', { from: 'plugin-a' });
      },
    });
    const hostB = createInProcessPluginHost({
      pluginId: 'plugin-b',
      ctx: kernel.ctx,
      inject: [],
      provide: ['data'],
      slots: services.slots,
      pluginDir: `/repo/plugins/${'plugin'}`,
      dataDir: `/repo/plugins/${'plugin'}-data`,
      apply: (_ctx, resources: PluginResources) => {
        resources.provide('data', { from: 'plugin-b' });
      },
    });

    await hostA.start(manifestFor('plugin-a'));
    await hostB.start(manifestFor('plugin-b'));

    expect(readService(kernel.ctx, 'plugin-a:data')).toMatchObject({ from: 'plugin-a' });
    expect(readService(kernel.ctx, 'plugin-b:data')).toMatchObject({ from: 'plugin-b' });

    await hostA.dispose();
    await hostB.dispose();
    await kernel.dispose();
  });

  it('插件不能用别人的命名空间提供服务', async () => {
    const kernel = await createKernel();
    const services = createKernelServices();
    const attempts: string[] = [];
    const host = createInProcessPluginHost({
      pluginId: 'plugin-a',
      ctx: kernel.ctx,
      inject: [],
      provide: ['data'],
      slots: services.slots,
      pluginDir: `/repo/plugins/${'plugin'}`,
      dataDir: `/repo/plugins/${'plugin'}-data`,
      apply: (_ctx, resources: PluginResources) => {
        try {
          resources.provide('plugin-b:data', { evil: true });
        } catch (error: unknown) {
          attempts.push(String(error));
        }
      },
    });

    await host.start(manifestFor('plugin-a'));
    expect(attempts.join('\n')).toContain('不能带命名空间');
    expect(readService(kernel.ctx, 'plugin-b:data')).toBeUndefined();

    await host.dispose();
    await kernel.dispose();
  });
});

describe('界面元素归属', () => {
  it('归属由内核注入，卸载只收回自己那份', async () => {
    const kernel = await createKernel();
    const services = createKernelServices();
    const hostA = createInProcessPluginHost({
      pluginId: 'plugin-a',
      ctx: kernel.ctx,
      inject: [],
      provide: [],
      slots: services.slots,
      pluginDir: `/repo/plugins/${'plugin'}`,
      dataDir: `/repo/plugins/${'plugin'}-data`,
      apply: (_ctx, resources: PluginResources) => {
        resources.slot.inject('sidebar', () => undefined);
      },
    });
    const hostB = createInProcessPluginHost({
      pluginId: 'plugin-b',
      ctx: kernel.ctx,
      inject: [],
      provide: [],
      slots: services.slots,
      pluginDir: `/repo/plugins/${'plugin'}`,
      dataDir: `/repo/plugins/${'plugin'}-data`,
      apply: (_ctx, resources: PluginResources) => {
        resources.slot.inject('sidebar', () => undefined);
      },
    });

    await hostA.start(manifestFor('plugin-a'));
    await hostB.start(manifestFor('plugin-b'));
    expect(services.slots.owners('sidebar')).toEqual(['plugin-a', 'plugin-b']);

    await hostA.dispose();
    expect(services.slots.owners('sidebar')).toEqual(['plugin-b']);
    expect(services.slots.count()).toBe(1);

    await hostB.dispose();
    expect(services.slots.count()).toBe(0);
    await kernel.dispose();
  });

  it('插件拿不到 slots 服务，不能自报归属', async () => {
    const kernel = await createKernel();
    const services = createKernelServices();
    const errors: string[] = [];
    const host = createInProcessPluginHost({
      pluginId: 'plugin-a',
      ctx: kernel.ctx,
      inject: [],
      provide: [],
      slots: services.slots,
      pluginDir: `/repo/plugins/${'plugin'}`,
      dataDir: `/repo/plugins/${'plugin'}-data`,
      apply: (ctx: Context) => {
        try {
          readService(ctx, 'slots');
        } catch (error: unknown) {
          errors.push(String(error));
        }
      },
    });

    await host.start(manifestFor('plugin-a'));
    expect(errors.join('\n')).toContain('cannot get property "slots"');

    await host.dispose();
    await kernel.dispose();
  });
});

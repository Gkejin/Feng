import { mkdtempSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createKernel } from '../../apps/base/src/kernel';
import { createPluginLoader, scanPluginManifests } from '../../apps/base/src/kernel/loader';
import { createKernelServices } from '../../apps/base/src/kernel/services';

const pluginsDir = fileURLToPath(new URL('../../plugins/', import.meta.url));

describe('示例插件走真实内核路径', () => {
  it('按清单装载，资源全部记在内核账上', async () => {
    const kernel = await createKernel();
    const services = createKernelServices();
    // 插件运行数据目录：真实布局下由窗口壳经基座传下来，单测里给一个临时目录。
    const pluginDataDir = mkdtempSync(join(tmpdir(), 'assistant-plugin-data-'));
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir,
      pluginDataDir,
      slots: services.slots,
    });
    const manifests = await scanPluginManifests(pluginsDir);
    expect(manifests.map((manifest) => manifest.id)).toContain('sample-panel');

    const loaded = await loader.load(manifests, 'sample-panel');
    expect(loaded).not.toBeNull();
    expect(await loader.resourceCounts('sample-panel')).toMatchObject({
      timer: 1,
      slot: 1,
      service: 1,
      port: 1,
      file: 1,
      total: 5,
    });
    expect(services.slots.count()).toBe(1);
    const provided = (kernel.ctx as unknown as Record<string, { text: string } | undefined>)[
      'sample-panel:samplePanel'
    ];
    expect(provided?.text).toBe('示例面板已就绪');

    await loader.unloadAll('测试卸载');
    expect(await loader.resourceCounts('sample-panel')).toBeNull();
    expect(services.slots.count()).toBe(0);
    expect((kernel.ctx as unknown as Record<string, unknown>)['sample-panel:samplePanel']).toBe(
      undefined,
    );

    await kernel.dispose();
  });
});

describe('卸载停掉插件自己开的定时器', () => {
  it('走真实清单装载示例插件，卸载后日志不再增长', async () => {
    const pluginsRoot = fileURLToPath(new URL('../../plugins/', import.meta.url));
    const pluginDataRoot = mkdtempSync(join(tmpdir(), 'assistant-plugin-data-'));
    const kernel = await createKernel();
    const services = createKernelServices();
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir: pluginsRoot,
      pluginDataDir: pluginDataRoot,
      slots: services.slots,
    });

    await loader.loadAll(await scanPluginManifests(pluginsRoot));
    // 插件日志落在内核下发的插件数据目录，不写回插件代码目录。
    const logFile = join(pluginDataRoot, 'sample-panel', 'panel.log');
    await writeFile(logFile, '');
    await new Promise<void>((resolve) => setTimeout(resolve, 1200));
    const before = (await readFile(logFile, 'utf8')).split('\n').filter(Boolean).length;
    expect(before).toBeGreaterThan(0);

    await loader.unloadAll('测试卸载');
    // 先等写盘队列落定再记基线：卸载瞬间可能还有一笔已开始的日志写入在路上，
    // 拿卸载前的行数直接比会把这一笔算成「卸载后还在增长」。
    await new Promise<void>((resolve) => setTimeout(resolve, 300));
    const afterUnload = (await readFile(logFile, 'utf8')).split('\n').filter(Boolean).length;
    await new Promise<void>((resolve) => setTimeout(resolve, 1200));
    expect((await readFile(logFile, 'utf8')).split('\n').filter(Boolean).length).toBe(afterUnload);

    await kernel.dispose();
  });
});

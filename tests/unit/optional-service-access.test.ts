import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel } from '../../apps/base/src/kernel';
import { createPluginLoader, scanPluginManifests } from '../../apps/base/src/kernel/loader';
import { createKernelServices } from '../../apps/base/src/kernel/services';
import { optionalService } from '../../plugins/novel/src/feng/server.ts';

/**
 * 清单 optional 里的服务基座不 inject（apps/base/src/kernel/loader.ts 只 inject requires）：
 * 插件直接读 ctx['某插件:服务'] 会抛「cannot get property … without inject」，
 * 写小说因此一直拿不到模型服务（走查 46、75）。这里走真实内核和装载器，不用假 ctx。
 */

declare global {
  var optionalProbe:
    { directThrew: boolean; viaReflect: unknown; ctx: Record<string, unknown> } | undefined;
}

const PROVIDER_SERVER = `
export default function apply(ctx, resources) {
  resources.provide('svc', { list: () => Promise.resolve({ services: ['甲'] }) });
}
`;

const CONSUMER_SERVER = `
export default function apply(ctx) {
  let directThrew = false;
  try {
    void ctx['prov:svc'];
  } catch {
    directThrew = true;
  }
  globalThis.optionalProbe = { directThrew, viaReflect: ctx.reflect.get('prov:svc', false), ctx };
}
`;

async function makePlugin(root: string, id: string, fengApp: object, server: string) {
  await mkdir(join(root, id, 'server'), { recursive: true });
  await writeFile(
    join(root, id, 'package.json'),
    JSON.stringify({
      name: id,
      fengApp: {
        id,
        title: id,
        server: 'server/index.mjs',
        client: 'client/index.js',
        provides: [],
        requires: [],
        slots: [],
        permissions: [],
        ...fengApp,
      },
    }),
  );
  await writeFile(join(root, id, 'server', 'index.mjs'), server);
}

let root = '';

afterEach(async () => {
  globalThis.optionalProbe = undefined;
  if (root !== '') await rm(root, { recursive: true, force: true });
  root = '';
});

describe('可选服务走真实内核取', () => {
  it('直接读属性会抛；借 reflect 取得到，optionalService 两条路都兜住', async () => {
    root = await mkdtemp(join(tmpdir(), 'feng-optional-service-'));
    const pluginDataDir = await mkdtemp(join(tmpdir(), 'feng-optional-data-'));
    await makePlugin(root, 'prov', { provides: ['svc'] }, PROVIDER_SERVER);
    await makePlugin(root, 'cons', { optional: ['prov:svc'] }, CONSUMER_SERVER);
    const kernel = await createKernel();
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir: root,
      pluginDataDir,
      slots: createKernelServices().slots,
    });
    try {
      const loaded = await loader.loadAll(await scanPluginManifests(root));
      expect(loaded.map((entry) => entry.manifest.id).sort()).toEqual(['cons', 'prov']);
      const probe = globalThis.optionalProbe;
      expect(probe?.directThrew).toBe(true);
      expect(typeof (probe?.viaReflect as { list?: unknown } | undefined)?.list).toBe('function');
      // 写小说用的取法：同一个真上下文里拿得到服务、能调。
      const service = optionalService(probe?.ctx as never, 'prov:svc');
      expect(await (service?.['list'] as () => Promise<unknown>)()).toEqual({ services: ['甲'] });
      // 没人提供的服务给 null，不抛。
      expect(optionalService(probe?.ctx as never, 'nobody:svc')).toBeNull();
      await loader.unloadAll('测试可选服务');
    } finally {
      await kernel.dispose();
      await rm(pluginDataDir, { recursive: true, force: true });
    }
  });
});

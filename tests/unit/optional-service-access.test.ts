import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel } from '../../apps/base/src/kernel';
import { createPluginLoader, scanPluginManifests } from '../../apps/base/src/kernel/loader';
import { createKernelServices } from '../../apps/base/src/kernel/services';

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
      // 借 reflect 取到的就是提供方那份，能调（写小说的 optionalService 走的就是这条，见 plugins/novel/test/feng.test.ts）。
      const viaReflect = probe?.viaReflect as { list: () => Promise<unknown> };
      expect(await viaReflect.list()).toEqual({ services: ['甲'] });
      // 没人提供的服务：reflect 给 undefined，不抛。
      const ctx = probe?.ctx as { reflect: { get: (name: string, strict: boolean) => unknown } };
      expect(ctx.reflect.get('nobody:svc', false)).toBeUndefined();
      await loader.unloadAll('测试可选服务');
    } finally {
      await kernel.dispose();
      await rm(pluginDataDir, { recursive: true, force: true });
    }
  });
});

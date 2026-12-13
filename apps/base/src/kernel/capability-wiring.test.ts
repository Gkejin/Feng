/**
 * ctx.fs 接线验收：插件经 loader 真正装载后拿得到能力对象；
 * 同进程与独立进程两条路都跑同一个 server fixture，顺带验 session-cleanup 读设置。
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PluginManifestLike } from '@feng/contracts';
import { CAP_ERROR_FS_OUT_OF_SCOPE } from './capabilities';
import { createKernel } from './index';
import { createPluginLoader, scanPluginManifests } from './loader';
import { createKernelServices } from './services';
import { createUtilityProcessHost } from './host/utility-process-host';

const PLUGIN_ID = 'cap-probe';
const SCRIPT = 'D:/临时/清理脚本.cjs';
const sessionCleanupUrl = pathToFileURL(
  join(process.cwd(), 'plugins', 'session-cleanup', 'server', 'index.mjs'),
).href;

const FIXTURE_SERVER = `
import { readScriptPath } from ${JSON.stringify(sessionCleanupUrl)};
export default async function apply(ctx, resources) {
  const scoped = ctx.fs();
  const result = { hasFs: typeof ctx.fs === 'function' };
  result.existsBefore = await scoped.exists('probe.txt');
  await scoped.mkdir('nested/deep');
  await scoped.writeText('nested/deep/probe.txt', 'hello');
  result.existsAfter = await scoped.exists('nested/deep/probe.txt');
  result.realpath = await scoped.realpath('nested/deep/probe.txt');
  result.script = await readScriptPath(ctx, resources);
  result.denied = [];
  const attempts = [
    ['exists', () => scoped.exists('../escape.txt')],
    ['mkdir', () => scoped.mkdir('../escape-dir')],
    ['remove', () => scoped.remove('../escape.txt')],
    ['realpath', () => scoped.realpath('../escape.txt')]
  ];
  for (const [name, attempt] of attempts) {
    try {
      await attempt();
      result.denied.push([name, 'ALLOWED']);
    } catch (error) {
      result.denied.push([name, String(error && error.code ? error.code : '')]);
    }
  }
  await scoped.writeText('result.json', JSON.stringify(result));
}
`;

const manifest: PluginManifestLike = {
  id: PLUGIN_ID,
  server: 'server/index.mjs',
  requires: [],
  provides: [],
};

let pluginsDir: string;
let dataRootBase: string;

beforeAll(async () => {
  pluginsDir = await mkdtemp(join(tmpdir(), 'assistant-caps-plugins-'));
  dataRootBase = await mkdtemp(join(tmpdir(), 'assistant-caps-data-'));
  await mkdir(join(pluginsDir, PLUGIN_ID, 'server'), { recursive: true });
  await writeFile(
    join(pluginsDir, PLUGIN_ID, 'package.json'),
    JSON.stringify({
      name: PLUGIN_ID,
      fengApp: {
        id: PLUGIN_ID,
        title: '能力接线探针',
        server: 'server/index.mjs',
        client: 'client/index.js',
        provides: [],
        requires: [],
        slots: [],
        permissions: [],
      },
    }),
  );
  await writeFile(join(pluginsDir, PLUGIN_ID, 'server', 'index.mjs'), FIXTURE_SERVER);
});

afterAll(async () => {
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(dataRootBase, { recursive: true, force: true });
});

async function prepareData(testName: string): Promise<string> {
  const dataRoot = join(dataRootBase, testName);
  const dataDir = join(dataRoot, PLUGIN_ID);
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, '设置.json'), JSON.stringify({ script: SCRIPT }));
  return dataRoot;
}

async function readResult(dataRoot: string): Promise<Record<string, unknown>> {
  const resultPath = join(dataRoot, PLUGIN_ID, 'result.json');
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      return JSON.parse(await readFile(resultPath, 'utf8')) as Record<string, unknown>;
    } catch {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error('插件没有写出 result.json');
}

function expectCapabilityResult(result: Record<string, unknown>, dataRoot: string): void {
  expect(result['hasFs']).toBe(true);
  expect(result['existsBefore']).toBe(false);
  expect(result['existsAfter']).toBe(true);
  expect(result['realpath']).toBe(
    realpathSync(join(dataRoot, PLUGIN_ID, 'nested', 'deep', 'probe.txt')),
  );
  expect(result['script']).toBe(SCRIPT);
  expect(result['denied']).toEqual([
    ['exists', CAP_ERROR_FS_OUT_OF_SCOPE],
    ['mkdir', CAP_ERROR_FS_OUT_OF_SCOPE],
    ['remove', CAP_ERROR_FS_OUT_OF_SCOPE],
    ['realpath', CAP_ERROR_FS_OUT_OF_SCOPE],
  ]);
}

describe('插件上下文接上 ctx.fs', () => {
  it('同进程 loader 装载后插件拿得到 ctx.fs，新方法可用且越界被拒', async () => {
    const dataRoot = await prepareData('in-process');
    const kernel = await createKernel();
    try {
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir,
        pluginDataDir: dataRoot,
        slots: createKernelServices().slots,
      });
      const loaded = await loader.load(await scanPluginManifests(pluginsDir), PLUGIN_ID);
      expect(loaded?.manifest.id).toBe(PLUGIN_ID);
      expectCapabilityResult(await readResult(dataRoot), dataRoot);
      await loader.unloadAll('能力接线测试');
    } finally {
      await kernel.dispose();
    }
  });

  it('独立进程宿主装载后插件也拿得到 ctx.fs', async () => {
    const dataRoot = await prepareData('process');
    const host = createUtilityProcessHost({
      pluginId: PLUGIN_ID,
      pluginDir: join(pluginsDir, PLUGIN_ID),
      serverEntry: join(pluginsDir, PLUGIN_ID, 'server', 'index.mjs'),
      dataDir: join(dataRoot, PLUGIN_ID),
      inject: [],
      hostEntry: join(process.cwd(), 'plugins', 'plugin-host', 'main.ts'),
    });
    try {
      await host.start(manifest);
      await host.invoke('invoke', { channel: 'ping' });
      expectCapabilityResult(await readResult(dataRoot), dataRoot);
    } finally {
      await host.dispose();
    }
  });
});

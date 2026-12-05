import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PluginManifest } from '../../packages/contracts/src/index';
import {
  fingerprintPlugin,
  lastGoodConfigPath,
  readLastGoodConfig,
  readStartMode,
  SAFE_MODE_PLUGIN_IDS,
  scheduleLastGoodWrite,
  selectStartPlugins,
  shouldCrashForTest,
} from '../../apps/base/src/start-mode';

/** 每个用例自己造一套插件目录 + 数据目录，互不影响。 */
function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** 测试插件的中文名：故意和编号大小写不同，能看出界面和原因句用的是中文名不是编号。 */
function pluginTitle(id: string): string {
  return `${id.toUpperCase()} 插件`;
}

interface FakePluginOptions {
  readonly id: string;
  readonly version?: string;
  readonly serverSource?: string;
  /** 往 node_modules 里塞个文件，用来验证它不参与哈希。 */
  readonly dependencySource?: string;
}

function makePlugin(pluginsDir: string, options: FakePluginOptions): PluginManifest {
  const pluginDir = join(pluginsDir, options.id);
  mkdirSync(join(pluginDir, 'server'), { recursive: true });
  writeFileSync(
    join(pluginDir, 'package.json'),
    `${JSON.stringify(
      {
        name: options.id,
        version: options.version ?? '0.1.0',
        fengApp: {
          id: options.id,
          title: pluginTitle(options.id),
          server: 'server/index.mjs',
          client: 'client/index.mjs',
          provides: [],
          requires: [],
          slots: ['sidebar'],
          permissions: [],
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  writeFileSync(
    join(pluginDir, 'server', 'index.mjs'),
    options.serverSource ?? `export default function apply() {}\n`,
    'utf8',
  );
  if (options.dependencySource !== undefined) {
    mkdirSync(join(pluginDir, 'node_modules', 'dep'), { recursive: true });
    writeFileSync(
      join(pluginDir, 'node_modules', 'dep', 'index.mjs'),
      options.dependencySource,
      'utf8',
    );
  }
  return {
    id: options.id,
    title: pluginTitle(options.id),
    server: 'server/index.mjs',
    client: 'client/index.mjs',
    provides: [],
    requires: [],
    slots: ['sidebar'],
    permissions: [],
  };
}

function makeManifests(ids: readonly string[]): PluginManifest[] {
  return ids.map((id) => ({
    id,
    title: pluginTitle(id),
    server: 'server/index.mjs',
    client: 'client/index.mjs',
    provides: [],
    requires: [],
    slots: ['sidebar'],
    permissions: [],
  }));
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return predicate();
}

describe('readStartMode', () => {
  it('不传或传不认识的值都当 normal', () => {
    expect(readStartMode({})).toBe('normal');
    expect(readStartMode({ FENG_START_MODE: '' })).toBe('normal');
    expect(readStartMode({ FENG_START_MODE: 'whatever' })).toBe('normal');
  });

  it('认得 last-good 与 safe', () => {
    expect(readStartMode({ FENG_START_MODE: 'last-good' })).toBe('last-good');
    expect(readStartMode({ FENG_START_MODE: 'safe' })).toBe('safe');
  });
});

describe('上次可用配置的写入', () => {
  it('normal 档稳定跑满注入的时长后写出，哈希与现算值一致', async () => {
    const pluginsDir = makeTempDir('m13-plugins-');
    const dataDir = makeTempDir('m13-data-');
    makePlugin(pluginsDir, { id: 'alpha', dependencySource: 'export const v = 1;\n' });
    makePlugin(pluginsDir, { id: 'beta' });
    const configPath = lastGoodConfigPath(dataDir);

    const cancel = scheduleLastGoodWrite({
      mode: 'normal',
      configPath,
      pluginsDir,
      pluginIds: ['alpha', 'beta'],
      delayMs: 30,
    });
    expect(await waitFor(() => existsSync(configPath))).toBe(true);
    cancel();

    const config = await readLastGoodConfig(configPath);
    expect(config).not.toBeNull();
    expect(typeof config!.writtenAt).toBe('string');
    expect(Number.isNaN(Date.parse(config!.writtenAt))).toBe(false);
    expect(config!.plugins.map((entry) => entry.id)).toEqual(['alpha', 'beta']);

    const alphaHash = await fingerprintPlugin(join(pluginsDir, 'alpha'));
    expect(config!.plugins[0]!.hash).toBe(alphaHash.hash);
    expect(config!.plugins[0]!.version).toBe('0.1.0');

    // 临时文件不能留下半份在旁边。
    expect(existsSync(`${configPath}.tmp-${process.pid}`)).toBe(false);
  });

  it('node_modules 里的内容不参与哈希', async () => {
    const pluginsDir = makeTempDir('m13-plugins-');
    makePlugin(pluginsDir, { id: 'alpha', dependencySource: 'export const v = 1;\n' });
    const before = await fingerprintPlugin(join(pluginsDir, 'alpha'));
    writeFileSync(
      join(pluginsDir, 'alpha', 'node_modules', 'dep', 'index.mjs'),
      'export const v = 2;\n',
    );
    const after = await fingerprintPlugin(join(pluginsDir, 'alpha'));
    expect(after.hash).toBe(before.hash);
  });

  it('last-good 档与 safe 档一律不写这份文件', async () => {
    for (const mode of ['last-good', 'safe'] as const) {
      const pluginsDir = makeTempDir('m13-plugins-');
      const dataDir = makeTempDir('m13-data-');
      makePlugin(pluginsDir, { id: 'alpha' });
      const configPath = lastGoodConfigPath(dataDir);

      const cancel = scheduleLastGoodWrite({
        mode,
        configPath,
        pluginsDir,
        pluginIds: ['alpha'],
        delayMs: 20,
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      cancel();
      expect(existsSync(configPath)).toBe(false);
    }
  });

  it('还没到点就取消，不会写出半份', async () => {
    const pluginsDir = makeTempDir('m13-plugins-');
    const dataDir = makeTempDir('m13-data-');
    makePlugin(pluginsDir, { id: 'alpha' });
    const configPath = lastGoodConfigPath(dataDir);

    const cancel = scheduleLastGoodWrite({
      mode: 'normal',
      configPath,
      pluginsDir,
      pluginIds: ['alpha'],
      delayMs: 120,
    });
    cancel();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(existsSync(configPath)).toBe(false);
  });
});

describe('selectStartPlugins', () => {
  it('normal 档原样全装，不算跳过', async () => {
    const pluginsDir = makeTempDir('m13-plugins-');
    const dataDir = makeTempDir('m13-data-');
    const manifests = makeManifests(['settings', 'alpha', 'beta']);
    for (const manifest of manifests) {
      makePlugin(pluginsDir, { id: manifest.id });
    }

    const selection = await selectStartPlugins({
      mode: 'normal',
      pluginsDir,
      manifests,
      configPath: lastGoodConfigPath(dataDir),
    });
    expect(selection.mode).toBe('normal');
    expect(selection.manifests.map((manifest) => manifest.id)).toEqual([
      'settings',
      'alpha',
      'beta',
    ]);
    expect(selection.skippedPlugins).toEqual([]);
  });

  it('last-good 档：改了 server 目录里文件的插件跳过，其余照装', async () => {
    const pluginsDir = makeTempDir('m13-plugins-');
    const dataDir = makeTempDir('m13-data-');
    for (const id of ['settings', 'alpha', 'beta']) {
      makePlugin(pluginsDir, { id });
    }
    const configPath = lastGoodConfigPath(dataDir);
    const cancel = scheduleLastGoodWrite({
      mode: 'normal',
      configPath,
      pluginsDir,
      pluginIds: ['settings', 'alpha', 'beta'],
      delayMs: 20,
    });
    expect(await waitFor(() => existsSync(configPath))).toBe(true);
    cancel();

    // 动了 beta 的 server 目录：它的哈希就对不上记录了。
    writeFileSync(
      join(pluginsDir, 'beta', 'server', 'index.mjs'),
      'export default function apply() { throw new Error("坏了"); }\n',
    );

    const selection = await selectStartPlugins({
      mode: 'last-good',
      pluginsDir,
      manifests: makeManifests(['settings', 'alpha', 'beta']),
      configPath,
    });
    expect(selection.mode).toBe('last-good');
    expect(selection.manifests.map((manifest) => manifest.id)).toEqual(['settings', 'alpha']);
    expect(selection.skippedPlugins).toEqual([{ id: 'beta', title: 'BETA 插件' }]);
    expect(selection.skipReasons.join('\n')).toContain('BETA 插件');
  });

  it('last-good 档：新加的插件也跳过', async () => {
    const pluginsDir = makeTempDir('m13-plugins-');
    const dataDir = makeTempDir('m13-data-');
    for (const id of ['settings', 'alpha', 'gamma']) {
      makePlugin(pluginsDir, { id });
    }
    const configPath = lastGoodConfigPath(dataDir);
    const cancel = scheduleLastGoodWrite({
      mode: 'normal',
      configPath,
      pluginsDir,
      pluginIds: ['settings', 'alpha'],
      delayMs: 20,
    });
    expect(await waitFor(() => existsSync(configPath))).toBe(true);
    cancel();

    const selection = await selectStartPlugins({
      mode: 'last-good',
      pluginsDir,
      manifests: makeManifests(['settings', 'alpha', 'gamma']),
      configPath,
    });
    expect(selection.manifests.map((manifest) => manifest.id)).toEqual(['settings', 'alpha']);
    expect(selection.skippedPlugins).toEqual([{ id: 'gamma', title: 'GAMMA 插件' }]);
  });

  it('没有上次可用配置时，last-good 按安全模式装', async () => {
    const pluginsDir = makeTempDir('m13-plugins-');
    const dataDir = makeTempDir('m13-data-');
    for (const id of ['settings', 'ui-frame', 'alpha', 'beta']) {
      makePlugin(pluginsDir, { id });
    }

    const selection = await selectStartPlugins({
      mode: 'last-good',
      pluginsDir,
      manifests: makeManifests(['settings', 'ui-frame', 'alpha', 'beta']),
      configPath: lastGoodConfigPath(dataDir),
    });
    expect(selection.manifests.map((manifest) => manifest.id)).toEqual(['settings', 'ui-frame']);
    expect(selection.skippedPlugins).toEqual([
      { id: 'alpha', title: 'ALPHA 插件' },
      { id: 'beta', title: 'BETA 插件' },
    ]);
    expect(selection.skipReasons[0]).toContain('没有读到上次可用配置');
    expect(selection.skipReasons.join('\n')).toContain('ALPHA 插件');
  });

  it('配置内容读不出来（不是合法 JSON）时也按安全模式装', async () => {
    const pluginsDir = makeTempDir('m13-plugins-');
    const dataDir = makeTempDir('m13-data-');
    for (const id of ['settings', 'alpha']) {
      makePlugin(pluginsDir, { id });
    }
    const configPath = lastGoodConfigPath(dataDir);
    writeFileSync(configPath, '{ 这不是 JSON', 'utf8');

    const selection = await selectStartPlugins({
      mode: 'last-good',
      pluginsDir,
      manifests: makeManifests(['settings', 'alpha']),
      configPath,
    });
    expect(selection.manifests.map((manifest) => manifest.id)).toEqual(['settings']);
  });

  it('safe 档只装名单里有的，名单里没装的不管', async () => {
    const pluginsDir = makeTempDir('m13-plugins-');
    const dataDir = makeTempDir('m13-data-');
    for (const id of ['settings', 'health', 'alpha', 'beta']) {
      makePlugin(pluginsDir, { id });
    }

    const selection = await selectStartPlugins({
      mode: 'safe',
      pluginsDir,
      manifests: makeManifests(['settings', 'health', 'alpha', 'beta']),
      configPath: lastGoodConfigPath(dataDir),
    });
    expect(selection.mode).toBe('safe');
    expect(selection.manifests.map((manifest) => manifest.id)).toEqual(['settings', 'health']);
    expect(selection.skippedPlugins).toEqual([
      { id: 'alpha', title: 'ALPHA 插件' },
      { id: 'beta', title: 'BETA 插件' },
    ]);
    expect(selection.skipReasons.join('\n')).toContain('ALPHA 插件');
    expect(SAFE_MODE_PLUGIN_IDS).toEqual(['settings', 'ui-frame', 'health', 'butler']);
  });
});

describe('造崩开关', () => {
  it('没有隐藏窗口标记时不生效', () => {
    expect(shouldCrashForTest('normal', { FENG_TEST_CRASH: 'normal' })).toBe(false);
    expect(
      shouldCrashForTest('normal', {
        FENG_TEST_CRASH: 'normal',
        FENG_E2E_HIDDEN: '0',
      }),
    ).toBe(false);
  });

  it('列表里命中的档才崩', () => {
    const env = {
      FENG_E2E_HIDDEN: '1',
      FENG_TEST_CRASH: 'normal, last-good',
    };
    expect(shouldCrashForTest('normal', env)).toBe(true);
    expect(shouldCrashForTest('last-good', env)).toBe(true);
    expect(shouldCrashForTest('safe', env)).toBe(false);
  });
});

describe('写出来的配置能被自己读回', () => {
  it('写入内容是可解析的 JSON，且带写入时间', async () => {
    const pluginsDir = makeTempDir('m13-plugins-');
    const dataDir = makeTempDir('m13-data-');
    makePlugin(pluginsDir, { id: 'alpha' });
    const configPath = lastGoodConfigPath(dataDir);
    const cancel = scheduleLastGoodWrite({
      mode: 'normal',
      configPath,
      pluginsDir,
      pluginIds: ['alpha'],
      delayMs: 20,
    });
    expect(await waitFor(() => existsSync(configPath))).toBe(true);
    cancel();

    const raw: unknown = JSON.parse(readFileSync(configPath, 'utf8'));
    expect(raw).toMatchObject({ plugins: [{ id: 'alpha' }] });
  });
});

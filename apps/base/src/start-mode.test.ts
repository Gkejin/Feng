import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginManifest, StartMode } from '@feng/contracts';
import {
  LAST_GOOD_CONFIG_FILE_NAME,
  selectStartPlugins,
  summarizeStartModeReason,
  type StartModeSelection,
} from './start-mode';

const manifest = (id: string, title = id): PluginManifest => ({
  id,
  title,
  server: 'server/index.js',
  client: 'client/index.js',
  provides: [],
  requires: [],
  slots: [],
  permissions: [],
});

let dataDir = '';

afterEach(async () => {
  if (dataDir !== '') {
    await rm(dataDir, { recursive: true, force: true });
    dataDir = '';
  }
});

const makeSelection = (mode: StartMode, skipReasons: readonly string[]): StartModeSelection => ({
  mode,
  manifests: [],
  skippedPlugins: [],
  skipReasons,
  lastGoodAt: '',
});

describe('档位选择携带上次可用配置时间', () => {
  it('正常档没有上次可用配置时间', async () => {
    const selection = await selectStartPlugins({
      mode: 'normal',
      pluginsDir: '',
      manifests: [],
      configPath: '',
    });

    expect(selection.lastGoodAt).toBe('');
  });

  it('安全模式没有上次可用配置时间，并记下被跳过插件的原因', async () => {
    const selection = await selectStartPlugins({
      mode: 'safe',
      pluginsDir: '',
      manifests: [manifest('sample-panel', '示例面板')],
      configPath: '',
    });

    expect(selection.lastGoodAt).toBe('');
    expect(selection.skippedPlugins).toEqual([{ id: 'sample-panel', title: '示例面板' }]);
    expect(selection.skipReasons.some((reason) => reason.includes('不在安全模式名单里'))).toBe(
      true,
    );
    // 原因句里写的是中文名，不是插件编号。
    expect(selection.skipReasons[0]).toContain('示例面板');
    expect(selection.skipReasons[0]).not.toContain('sample-panel');
  });

  it('上次可用配置存在时带上它的写入时间', async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'start-mode-last-good-'));
    const configPath = join(dataDir, LAST_GOOD_CONFIG_FILE_NAME);
    await writeFile(
      configPath,
      `{
  "writtenAt": "2026-11-20T06:03:00.000Z",
  "plugins": []
}\n`,
      'utf8',
    );

    const selection = await selectStartPlugins({
      mode: 'last-good',
      pluginsDir: '',
      manifests: [manifest('sample-panel', '示例面板')],
      configPath,
    });

    expect(selection.lastGoodAt).toBe('2026-11-20T06:03:00.000Z');
    expect(selection.skippedPlugins).toEqual([{ id: 'sample-panel', title: '示例面板' }]);
    expect(selection.skipReasons.some((reason) => reason.includes('不在上次可用配置里'))).toBe(
      true,
    );
    expect(selection.skipReasons[0]).toContain('示例面板');
  });

  it('没有上次可用配置时不带时间，并把缺失本身作为第一条原因', async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'start-mode-no-last-good-'));

    const selection = await selectStartPlugins({
      mode: 'last-good',
      pluginsDir: '',
      manifests: [manifest('sample-panel')],
      configPath: join(dataDir, LAST_GOOD_CONFIG_FILE_NAME),
    });

    expect(selection.lastGoodAt).toBe('');
    expect(selection.skipReasons[0]).toContain('没有读到上次可用配置');
  });
});

describe('降档原因汇总', () => {
  it('取第一条原因并去掉句尾句号', () => {
    const selection = makeSelection('safe', [
      '插件「dispatch」不在安全模式名单里，本次跳过。',
      '插件「memory」不在安全模式名单里，本次跳过。',
    ]);

    expect(summarizeStartModeReason(selection)).toBe(
      '插件「dispatch」不在安全模式名单里，本次跳过',
    );
  });

  it('没有原因时按档位给出兜底文案，正常档为空', () => {
    expect(summarizeStartModeReason(makeSelection('safe', []))).toBe('按安全模式启动');
    expect(summarizeStartModeReason(makeSelection('last-good', []))).toBe('按上次可用配置启动');
    expect(summarizeStartModeReason(makeSelection('normal', []))).toBe('');
  });
});

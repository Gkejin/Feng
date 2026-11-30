import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  isValidPluginControlAction,
  isValidPluginId,
  MAX_PLUGIN_ID_LENGTH,
  PLUGIN_CONTROL_ACTIONS,
} from './plugin-control-input';

const preloadSource = readFileSync(
  fileURLToPath(new URL('../preload.ts', import.meta.url)),
  'utf8',
);

describe('preload 插件命令入参校验', () => {
  it.each(PLUGIN_CONTROL_ACTIONS)('放行白名单动作：%s', (action) => {
    expect(isValidPluginControlAction(action)).toBe(true);
  });

  it.each(['plugin:reload', 'plugin:load:extra', '', 1, null])('拦掉白名单外动作：%s', (action) => {
    expect(isValidPluginControlAction(action)).toBe(false);
  });

  it.each(['sample-panel', 'a', `x${'9'.repeat(MAX_PLUGIN_ID_LENGTH - 1)}`])(
    '放行合法插件编号：%s',
    (pluginId) => {
      expect(isValidPluginId(pluginId)).toBe(true);
    },
  );

  it.each([
    '',
    '../sample-panel',
    'sample/panel',
    'sample\\panel',
    'sample panel',
    'sample:panel',
    `x${'9'.repeat(MAX_PLUGIN_ID_LENGTH)}`,
    123,
  ])('拦掉非法插件编号：%s', (pluginId) => {
    expect(isValidPluginId(pluginId)).toBe(false);
  });

  it('preload 内联副本与纯校验模块的关键常量一致', () => {
    expect(preloadSource).toContain(
      "const PLUGIN_CONTROL_ACTIONS = ['plugin:load', 'plugin:unload']",
    );
    expect(preloadSource).toContain('const PLUGIN_ID_PATTERN = /^[A-Za-z0-9_-]+$/;');
    expect(preloadSource).toContain(`const MAX_PLUGIN_ID_LENGTH = ${MAX_PLUGIN_ID_LENGTH};`);
    expect(preloadSource).toContain('if (!isValidPluginControlAction(action))');
    expect(preloadSource).toContain('if (!isValidPluginId(pluginId))');
  });
});

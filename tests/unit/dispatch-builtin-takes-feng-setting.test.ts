import { describe, expect, it } from 'vitest';
import {
  defaultSettingValues,
  definitionOf,
  type SettingsDeclarationsView,
} from '../../packages/contracts/src/index';

interface SettingsPluginModule {
  readonly SETTINGS_DECLARATIONS_VIEW: SettingsDeclarationsView;
}

interface ButlerAllowlistModule {
  readonly ALLOWED_SETTING_KEYS: readonly string[];
}

const KEY = 'dispatch.builtinTakesFengPins';

describe('内置派活接管点名风的开关登记', () => {
  it('契约登记成通用组布尔项，默认关，说明写明开了不再交给派满风', () => {
    const definition = definitionOf(KEY);
    expect(definition).toMatchObject({
      key: KEY,
      group: '通用',
      kind: 'boolean',
      defaultValue: false,
      advanced: true,
      description: '内置派活接管点名风的件，开了就不再交给派满风',
    });
    expect(defaultSettingValues()[KEY]).toBe(false);
  });

  it('设置页分组和索引里都看不到它（隐藏项）', async () => {
    const module = (await import(
      // @ts-expect-error 插件入口是普通 .mjs，没有单独的声明文件。
      '../../plugins/settings/server/index.mjs'
    )) as SettingsPluginModule;
    const view = module.SETTINGS_DECLARATIONS_VIEW;
    const general = view.groups.find((group) => group.id === 'general');
    const schema = general?.schema as { properties?: Record<string, unknown> };
    expect(Object.keys(schema.properties ?? {})).not.toContain(KEY);
    expect(view.index.map((entry) => entry.id)).not.toContain(KEY);
  });

  it('管家白名单放行，主助手经管家能改', async () => {
    const module = (await import('../../plugins/butler/allowlist.mjs')) as ButlerAllowlistModule;
    expect(module.ALLOWED_SETTING_KEYS).toContain(KEY);
  });

  it('派活接线照旧现读这个键：开着接管点名风的件，默认关时仍交给派满风', async () => {
    const source = await import('node:fs/promises').then((fs) =>
      fs.readFile(new URL('../../plugins/dispatch/center-wiring.mjs', import.meta.url), 'utf8'),
    );
    expect(source).toContain(`values['${KEY}'] === true`);
  });
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DISABLED_PLUGINS_SETTING_KEY,
  SIDEBAR_PLUGIN_ORDER_SETTING_KEY,
  type SettingsView,
} from '@feng/contracts';
import { createSettingsService, openStore, type SettingsService, type Store } from '@feng/store';
import {
  SKIP_DEFAULT_DISABLED_ENV,
  applyFirstRunDefaults,
  firstPluginOrder,
  DEFAULT_DISABLED_PLUGIN_IDS,
  planFirstRunDefaults,
} from './default-disabled';

const migrationsDir = fileURLToPath(new URL('../../../packages/store/migrations', import.meta.url));
const temporaryDirs: string[] = [];
const temporaryStores: Store[] = [];

function makeSettings(): SettingsService {
  const dir = mkdtempSync(join(tmpdir(), 'default-disabled-test-'));
  temporaryDirs.push(dir);
  const store = openStore(join(dir, 'settings.db'), migrationsDir);
  temporaryStores.push(store);
  return createSettingsService(store);
}

afterEach(() => {
  for (const store of temporaryStores.splice(0)) {
    store.close();
  }
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const OLD_USER_ORDER = ['memory', 'schedule', 'knowledge', 'page:canvas', 'page:gemini-bridge'];

function emptyView(origins: Record<string, 'default' | 'local' | 'session'> = {}): SettingsView {
  return { values: {}, origins, changedDefaults: [], problems: [] };
}

describe('新装写一次默认停用表', () => {
  it('空库写出默认停用表，成员插件和基础插件不在里面', () => {
    const settings = makeSettings();
    expect(applyFirstRunDefaults(settings, {})).toEqual({
      disabledWritten: true,
      orderWritten: false,
    });
    expect(settings.get(DISABLED_PLUGINS_SETTING_KEY)).toEqual([...DEFAULT_DISABLED_PLUGIN_IDS]);
    expect(settings.all().origins[DISABLED_PLUGINS_SETTING_KEY]).toBe('local');
    // 新装不补左栏顺序：新装左栏本来只有开着的成员插件。
    expect(settings.all().origins[SIDEBAR_PLUGIN_ORDER_SETTING_KEY]).toBe('default');
    for (const id of ['member-feng', 'member-claude', 'task-board', 'settings', 'ui-frame']) {
      expect(DEFAULT_DISABLED_PLUGIN_IDS).not.toContain(id);
    }
  });

  it('写完之后完全照用户的：用户把插件开回来，下次启动不再写停用表', () => {
    const settings = makeSettings();
    applyFirstRunDefaults(settings, {});
    settings.set(DISABLED_PLUGINS_SETTING_KEY, ['canvas']);
    const second = applyFirstRunDefaults(settings, {});
    expect(second.disabledWritten).toBe(false);
    expect(settings.get(DISABLED_PLUGINS_SETTING_KEY)).toEqual(['canvas']);
    // 库里已有 local 设置，这一趟按老用户补一次顺序：补的是当下开着的那些。
    expect(second.orderWritten).toBe(true);
    expect(settings.get(SIDEBAR_PLUGIN_ORDER_SETTING_KEY)).toEqual([
      'memory',
      'schedule',
      'knowledge',
      'page:gemini-bridge',
    ]);
    // 再启动一次两样都不动了。
    expect(applyFirstRunDefaults(settings, {})).toEqual({
      disabledWritten: false,
      orderWritten: false,
    });
    expect(settings.get(DISABLED_PLUGINS_SETTING_KEY)).toEqual(['canvas']);
    expect(settings.get(SIDEBAR_PLUGIN_ORDER_SETTING_KEY)).toEqual([
      'memory',
      'schedule',
      'knowledge',
      'page:gemini-bridge',
    ]);
  });

  it('测试开关设成 1 时新装也不写停用表', () => {
    const settings = makeSettings();
    expect(applyFirstRunDefaults(settings, { [SKIP_DEFAULT_DISABLED_ENV]: '1' })).toEqual({
      disabledWritten: false,
      orderWritten: false,
    });
    expect(settings.get(DISABLED_PLUGINS_SETTING_KEY)).toEqual([]);
    expect(settings.all().origins[DISABLED_PLUGINS_SETTING_KEY]).toBe('default');
  });
});

describe('老用户升级', () => {
  it('有 local 设置的老库不写停用表，补一次左栏顺序', () => {
    const settings = makeSettings();
    settings.set('theme', 'dark');
    expect(applyFirstRunDefaults(settings, {})).toEqual({
      disabledWritten: false,
      orderWritten: true,
    });
    expect(settings.get(DISABLED_PLUGINS_SETTING_KEY)).toEqual([]);
    expect(settings.all().origins[DISABLED_PLUGINS_SETTING_KEY]).toBe('default');
    expect(settings.get(SIDEBAR_PLUGIN_ORDER_SETTING_KEY)).toEqual(OLD_USER_ORDER);
    expect(settings.all().origins[SIDEBAR_PLUGIN_ORDER_SETTING_KEY]).toBe('local');
  });

  it('老用户有顺序的库不动顺序', () => {
    const settings = makeSettings();
    settings.set('theme', 'dark');
    settings.set(SIDEBAR_PLUGIN_ORDER_SETTING_KEY, ['memory']);
    const before = settings.get(SIDEBAR_PLUGIN_ORDER_SETTING_KEY);
    applyFirstRunDefaults(settings, {});
    expect(settings.get(SIDEBAR_PLUGIN_ORDER_SETTING_KEY)).toEqual(before);
  });

  it('停用表和顺序都已有的老库两样都不动', () => {
    const settings = makeSettings();
    settings.set('theme', 'dark');
    settings.set(DISABLED_PLUGINS_SETTING_KEY, ['canvas']);
    settings.set(SIDEBAR_PLUGIN_ORDER_SETTING_KEY, ['knowledge']);
    expect(applyFirstRunDefaults(settings, {})).toEqual({
      disabledWritten: false,
      orderWritten: false,
    });
    expect(settings.get(DISABLED_PLUGINS_SETTING_KEY)).toEqual(['canvas']);
    expect(settings.get(SIDEBAR_PLUGIN_ORDER_SETTING_KEY)).toEqual(['knowledge']);
  });
});

describe('planFirstRunDefaults 只看库里的现状', () => {
  it('空库照默认表写、不补顺序；会话级覆盖不算老用户', () => {
    expect(planFirstRunDefaults(emptyView(), {})).toEqual({
      disabled: [...DEFAULT_DISABLED_PLUGIN_IDS],
      pluginOrder: null,
    });
    expect(planFirstRunDefaults(emptyView({ theme: 'session' }), {})).toEqual({
      disabled: [...DEFAULT_DISABLED_PLUGIN_IDS],
      pluginOrder: null,
    });
  });

  it('有 local 设置只补顺序；开关打开时两样都不写', () => {
    expect(planFirstRunDefaults(emptyView({ theme: 'local' }), {})).toEqual({
      disabled: null,
      pluginOrder: OLD_USER_ORDER,
    });
    expect(
      planFirstRunDefaults(emptyView({ theme: 'local' }), { [SKIP_DEFAULT_DISABLED_ENV]: '1' }),
    ).toEqual({
      disabled: null,
      pluginOrder: OLD_USER_ORDER,
    });
    expect(
      planFirstRunDefaults(emptyView({ [DISABLED_PLUGINS_SETTING_KEY]: 'local' }), {}),
    ).toEqual({
      disabled: null,
      pluginOrder: OLD_USER_ORDER,
    });
  });

  it('默认顺序里关着的插件不写进顺序，page: 开头的换回插件编号查停用清单', () => {
    expect(firstPluginOrder([])).toEqual(OLD_USER_ORDER);
    expect(firstPluginOrder(['memory', 'canvas', 'gemini-bridge'])).toEqual([
      'schedule',
      'knowledge',
    ]);
  });
});

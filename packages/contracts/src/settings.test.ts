import { describe, expect, it } from 'vitest';
import {
  BACKUP_SCHEDULE_SETTING_KEY,
  CORE_PLUGIN_IDS,
  DISABLED_PLUGINS_SETTING_KEY,
  PROTECTED_PLUGIN_IDS,
  SIDEBAR_PLUGIN_ORDER_SETTING_KEY,
  SETTING_DEFINITIONS,
  SETTINGS_VERSION,
  defaultSettingValues,
  definitionOf,
  isKnownSetting,
  isSettingsRestoreTarget,
  isSettingsView,
  parseSettingsChange,
  validateSettingValue,
} from './settings';

describe('设置项 schema', () => {
  it('每条声明的说明 ≤20 字、别名 ≥3 条、键不重复', () => {
    const keys = new Set<string>();
    for (const definition of SETTING_DEFINITIONS) {
      expect(keys.has(definition.key), `${definition.key} 重复`).toBe(false);
      keys.add(definition.key);
      expect(definition.description.length).toBeLessThanOrEqual(20);
      expect(definition.aliases.length).toBeGreaterThanOrEqual(3);
      expect(definition.group).not.toBe('');
    }
    expect(SETTINGS_VERSION).not.toBe('');
  });

  it('默认值齐全且类型合法', () => {
    const defaults = defaultSettingValues();
    expect(Object.keys(defaults).length).toBe(SETTING_DEFINITIONS.length);
    for (const definition of SETTING_DEFINITIONS) {
      expect(validateSettingValue(definition.key, defaults[definition.key]).ok).toBe(true);
    }
  });

  it.each([
    ['theme', 'dark', true],
    ['theme', '暖灰', false],
    ['notify.mode', 'always', true],
    ['notify.mode', 'never', true],
    ['notify.mode', 'sometimes', false],
    ['notify.quietHours', '22:00-08:00', true],
    ['notify.quietHours', '25:00-08:00', false],
    ['notify.taskCompletion', false, true],
    ['reading.fontSize', 200, true],
    ['reading.fontSize', 201, false],
    ['reading.fontSize', '200', false],
    ['reading.lineFocus', '3', true],
    ['reading.lineFocus', 7, false],
    ['wakeLock.enabled', false, true],
  ])('%s=%j 的校验结果是 %s', (key, value, expected) => {
    expect(validateSettingValue(key, value).ok).toBe(expected);
  });

  it('停用插件清单默认是空数组，且立即生效', () => {
    const definition = definitionOf(DISABLED_PLUGINS_SETTING_KEY);

    expect(definition).toMatchObject({
      key: DISABLED_PLUGINS_SETTING_KEY,
      kind: 'stringArray',
      defaultValue: [],
      requiresRestart: false,
    });
    expect(validateSettingValue(DISABLED_PLUGINS_SETTING_KEY, []).ok).toBe(true);
    expect(validateSettingValue(DISABLED_PLUGINS_SETTING_KEY, ['dispatch-rules']).ok).toBe(true);
    expect(validateSettingValue(DISABLED_PLUGINS_SETTING_KEY, 'dispatch-rules').ok).toBe(false);
    expect(validateSettingValue(DISABLED_PLUGINS_SETTING_KEY, [42]).ok).toBe(false);
    for (const id of PROTECTED_PLUGIN_IDS) {
      expect(validateSettingValue(DISABLED_PLUGINS_SETTING_KEY, [id]).ok).toBe(false);
    }
  });

  it('侧栏插件顺序默认空数组，存字符串数组能读回', () => {
    const definition = definitionOf(SIDEBAR_PLUGIN_ORDER_SETTING_KEY);

    expect(SIDEBAR_PLUGIN_ORDER_SETTING_KEY).toBe('sidebar.pluginOrder');
    expect(definition).toMatchObject({
      key: SIDEBAR_PLUGIN_ORDER_SETTING_KEY,
      kind: 'stringArray',
      defaultValue: [],
      requiresRestart: false,
    });
    expect(defaultSettingValues()[SIDEBAR_PLUGIN_ORDER_SETTING_KEY]).toEqual([]);
    expect(validateSettingValue(SIDEBAR_PLUGIN_ORDER_SETTING_KEY, []).ok).toBe(true);
    expect(
      validateSettingValue(SIDEBAR_PLUGIN_ORDER_SETTING_KEY, ['dispatch-rules', 'task-board']).ok,
    ).toBe(true);
    expect(validateSettingValue(SIDEBAR_PLUGIN_ORDER_SETTING_KEY, 'dispatch-rules').ok).toBe(false);
    expect(validateSettingValue(SIDEBAR_PLUGIN_ORDER_SETTING_KEY, [42]).ok).toBe(false);
  });

  it('受保护的基础插件全在核心插件名单里', () => {
    expect(CORE_PLUGIN_IDS.length).toBe(17);
    for (const id of PROTECTED_PLUGIN_IDS) {
      expect(CORE_PLUGIN_IDS).toContain(id);
    }
  });

  it('带白名单的数组设置逐项查，不认的值写不进去', () => {
    expect(definitionOf('memory.syncClients')).toMatchObject({
      key: 'memory.syncClients',
      kind: 'stringArray',
      allowed: ['claude', 'codex', 'antigravity', 'feng'],
    });
    const rejected = validateSettingValue('memory.syncClients', ['evil']);
    expect(rejected.ok).toBe(false);
    expect(rejected.message).toContain('evil');
    expect(validateSettingValue('memory.syncClients', ['claude', 'feng']).ok).toBe(true);
  });

  it('备份档位默认每周，只认每小时、每天、每周三档', () => {
    const definition = definitionOf(BACKUP_SCHEDULE_SETTING_KEY);

    expect(BACKUP_SCHEDULE_SETTING_KEY).toBe('backup.schedule');
    expect(definition).toMatchObject({
      key: 'backup.schedule',
      group: '备份',
      kind: 'enum',
      defaultValue: 'weekly',
      allowed: ['hourly', 'daily', 'weekly'],
    });
    expect(validateSettingValue(BACKUP_SCHEDULE_SETTING_KEY, 'hourly').ok).toBe(true);
    expect(validateSettingValue(BACKUP_SCHEDULE_SETTING_KEY, 'daily').ok).toBe(true);
    expect(validateSettingValue(BACKUP_SCHEDULE_SETTING_KEY, 'weekly').ok).toBe(true);
    expect(validateSettingValue(BACKUP_SCHEDULE_SETTING_KEY, 'monthly').ok).toBe(false);
    expect(validateSettingValue(BACKUP_SCHEDULE_SETTING_KEY, 3).ok).toBe(false);
  });

  it('版式四项都在设置结构里', () => {
    const keys = SETTING_DEFINITIONS.map((item) => item.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'reading.fontSize',
        'reading.lineHeight',
        'reading.maxWidth',
        'reading.lineFocus',
      ]),
    );
    expect(definitionOf('reading.lineFocus')?.allowed).toEqual(['off', '1', '3', '5']);
  });

  it('分级恢复的目标形状只认全量、单项、分组与快照路径', () => {
    expect(isSettingsRestoreTarget({ scope: 'all' })).toBe(true);
    expect(isSettingsRestoreTarget({ scope: 'key', key: 'theme' })).toBe(true);
    expect(isSettingsRestoreTarget({ scope: 'group', group: '外观' })).toBe(true);
    expect(isSettingsRestoreTarget({ from: 'C:\\snapshot.json' })).toBe(true);
    expect(isSettingsRestoreTarget({ scope: 'key' })).toBe(false);
    expect(isSettingsRestoreTarget({ scope: 'all', from: 'x' })).toBe(false);
    expect(isSettingsRestoreTarget(null)).toBe(false);
  });

  it('资料文件夹是设置页显示名，源码位置收进高级', () => {
    expect(definitionOf('knowledge.directory')?.aliases[0]).toBe('资料文件夹');
    expect(definitionOf('knowledge.repoRoot')?.advanced).toBe(true);
  });

  it('未知键不进白名单', () => {
    expect(isKnownSetting('theme')).toBe(true);
    expect(isKnownSetting('security.mode')).toBe(true);
    expect(isKnownSetting('nope')).toBe(false);
    expect(validateSettingValue('nope', 1).ok).toBe(false);
  });

  it('SettingsView 与 settings/changed 守卫挡住残缺字段', () => {
    const view = {
      values: { theme: 'dark' },
      origins: { theme: 'local' },
      changedDefaults: [],
      problems: [],
    };
    expect(isSettingsView(view)).toBe(true);
    expect(isSettingsView({ values: { theme: 'dark' } })).toBe(false);
    expect(
      parseSettingsChange({ type: 'settings/changed', requestId: null, view })?.view.values,
    ).toEqual({ theme: 'dark' });
    expect(parseSettingsChange({ type: 'plugins:state', requestId: null, view })).toBeNull();
  });
});

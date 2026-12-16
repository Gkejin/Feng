import { describe, expect, it } from 'vitest';
import { SETTING_DEFINITIONS } from '@feng/contracts';
import {
  DISPATCH_INDEX,
  PREFERRED_SUGGESTIONS,
  searchHits,
  searchShownKeys,
  settingsIndex,
  themeSectionShown,
} from './SettingsPage';
import { pluginSettingPlaceText } from '../../host/plugin-settings';
import { requestOpenUsage, takeUsageOpen } from '../status/UsageCard';

describe('设置里搜额度', () => {
  it('搜「额度」这几种说法，第一项落到「订阅额度」', () => {
    for (const term of ['额度', '5 小时额度', '周额度', '还剩多少', '额度用完']) {
      expect(searchHits(DISPATCH_INDEX, term)[0]?.key).toBe('usage.quota');
    }
  });

  it('「额度」不再落到模型服务；搜「添加服务」仍落到模型服务', () => {
    const quota = searchHits(DISPATCH_INDEX, '额度').map((item) => item.key);
    expect(quota).not.toContain('models.services');
    expect(searchHits(DISPATCH_INDEX, '添加服务')[0]?.key).toBe('models.services');
  });
});

describe('点「订阅额度」打开用量浮层', () => {
  it('发一次请求，用量按钮接走一次；接走后不再重复打开', () => {
    expect(takeUsageOpen()).toBe(false);
    requestOpenUsage();
    expect(takeUsageOpen()).toBe(true);
    expect(takeUsageOpen()).toBe(false);
  });

  it('当时没有按钮接，过了几秒不再突然弹出来', () => {
    requestOpenUsage(1000);
    expect(takeUsageOpen(5000)).toBe(false);
    expect(takeUsageOpen(5001)).toBe(false);
  });
});

describe('记忆、资料库的设置搬进各自的页后照样搜得到', () => {
  const declarations = [
    { id: 'memory-sync', group: '记忆同步', schema: { properties: { 'memory.syncEnabled': {} } } },
    { id: 'knowledge', group: '资料库', schema: { properties: { 'knowledge.directory': {} } } },
    { id: 'notify', group: '通知', schema: { properties: { 'notify.quiet': {} } } },
  ];
  const index = settingsIndex(declarations);

  it('搜「记忆同步」：结果归记忆插件，结果行写「在记忆页 › 设置」', () => {
    const hit = searchHits(index, '记忆同步').find((item) => item.key === 'memory.syncEnabled');
    expect(hit?.pluginId).toBe('memory');
    expect(pluginSettingPlaceText(hit?.pluginId ?? '', true)).toBe('在记忆页 › 设置');
  });

  it('插件关着：结果行指向插件中心', () => {
    const hit = searchHits(index, '记忆同步').find((item) => item.key === 'memory.syncEnabled');
    expect(pluginSettingPlaceText(hit?.pluginId ?? '', false)).toBe(
      '在记忆页（插件没开，去插件中心打开）',
    );
  });

  it('资料库组归资料库插件；风本身的组不带插件，照旧在设置页里定位', () => {
    expect(
      searchHits(index, '资料库').find((item) => item.key === 'knowledge.directory')?.pluginId,
    ).toBe('knowledge');
    expect(
      searchHits(index, '通知').find((item) => item.key === 'notify.quiet')?.pluginId,
    ).toBeUndefined();
  });
});

describe('搜索时只留命中的项', () => {
  const index = settingsIndex([
    { id: 'notify', group: '通知', schema: { properties: { 'notify.quiet': {} } } },
    { id: 'reading', group: '阅读', schema: { properties: { 'reading.fontSize': {} } } },
    { id: 'knowledge', group: '资料库', schema: { properties: { 'knowledge.directory': {} } } },
  ]);

  it('没在搜、或一项都没命中：回 null，整页照常全显示', () => {
    expect(searchShownKeys(index, '')).toBeNull();
    expect(searchShownKeys(index, '   ')).toBeNull();
    expect(searchShownKeys(index, '不存在的设置xyz')).toBeNull();
  });

  it('按组名命中：只留这一组的项', () => {
    expect([...(searchShownKeys(index, '通知') ?? [])]).toEqual(['notify.quiet']);
  });

  it('搬去插件页的项不算在这页留的里头（它们在上面单列一行）', () => {
    expect(searchShownKeys(index, '资料库')?.has('knowledge.directory')).toBe(false);
  });

  it('自画节的项照样留：搜「额度」留订阅额度', () => {
    expect(searchShownKeys(index, '额度')?.has('usage.quota')).toBe(true);
  });
});

describe('搜「自定义主题」主题那块照样画出来（复审 R17）', () => {
  const index = settingsIndex([
    {
      id: 'appearance',
      group: '外观',
      schema: { properties: { theme: {}, 'theme.package': {}, 'reading.fontSize': {} } },
    },
  ]);

  it('theme.custom 藏在外观声明外，搜它的别名也命中，主题那块要留', () => {
    const shownKeys = searchShownKeys(index, '自定义主题');
    expect(shownKeys?.has('theme.custom')).toBe(true);
    expect(
      themeSectionShown({
        hasAppearance: true,
        shownKeys,
        onlyModified: false,
        modified: new Set(),
      }),
    ).toBe(true);
  });

  it('搜别的没命中主题项时不留；没有外观这组时不留', () => {
    const shownKeys = new Set(['reading.fontSize']);
    expect(
      themeSectionShown({
        hasAppearance: true,
        shownKeys,
        onlyModified: false,
        modified: new Set(),
      }),
    ).toBe(false);
    expect(
      themeSectionShown({
        hasAppearance: false,
        shownKeys: null,
        onlyModified: false,
        modified: new Set(),
      }),
    ).toBe(false);
  });

  it('只看我改过的：主题项改过才留', () => {
    const base = { hasAppearance: true, shownKeys: null, onlyModified: true } as const;
    expect(themeSectionShown({ ...base, modified: new Set(['reading.fontSize']) })).toBe(false);
    expect(themeSectionShown({ ...base, modified: new Set(['theme.package']) })).toBe(true);
  });
});

describe('搜不到时给的建议词', () => {
  const index = settingsIndex([
    {
      id: 'all',
      group: '全部',
      schema: {
        properties: Object.fromEntries(SETTING_DEFINITIONS.map((item) => [item.key, {}])),
      },
    },
  ]);

  it('三个词都是设置页上某一项的名字，改了名这里会红（字号那项改叫界面缩放）', () => {
    for (const term of PREFERRED_SUGGESTIONS) {
      expect(index.some((item) => item.name === term)).toBe(true);
    }
    expect(PREFERRED_SUGGESTIONS).toHaveLength(3);
  });

  it('点「界面缩放」搜到的就是阅读里那一项', () => {
    expect(searchHits(index, '界面缩放').map((item) => item.key)).toEqual(['reading.fontSize']);
  });
});

import { describe, expect, it } from 'vitest';
import {
  SLOT_DECLARED_EVENT,
  SLOT_KINDS,
  SETTINGS_DECLARED_EVENT,
  parseIframePanelDeclaration,
  parseIframePanelDeclarations,
  parseSettingsDeclaration,
  parseSettingsDeclarations,
  parseSettingsIndex,
  parseSettingsIndexEntry,
  parseSlotDeclaredEvent,
} from './slots';

const DECLARATION = {
  id: 'sample-sidebar',
  pluginId: 'sample-panel',
  slot: 'sidebar.panel',
  title: '示例面板',
  a11yTitle: '示例面板',
  url: 'plugin://sample-panel/client/index.mjs',
  maxHeight: 320,
  order: 10,
};

describe('落点契约', () => {
  it('三种落点名字固定，事件名带命名空间', () => {
    expect(SLOT_KINDS).toEqual(['sidebar.panel', 'settings.section', 'chat.card']);
    expect(SLOT_DECLARED_EVENT).toBe('slot/declared');
    expect(SETTINGS_DECLARED_EVENT).toBe('settings/declared');
  });

  it.each(SLOT_KINDS)('%s 声明合法', (slot) => {
    expect(parseIframePanelDeclaration({ ...DECLARATION, slot })?.slot).toBe(slot);
  });

  it('url 必须指向本插件的 plugin:// origin', () => {
    expect(parseIframePanelDeclaration(DECLARATION)).not.toBeNull();
    expect(parseIframePanelDeclaration({ ...DECLARATION, url: 'app://local/x' })).toBeNull();
    expect(
      parseIframePanelDeclaration({ ...DECLARATION, url: 'plugin://another-plugin/x' }),
    ).toBeNull();
    expect(
      parseIframePanelDeclaration({ ...DECLARATION, url: 'plugin://sample-panel' }),
    ).toBeNull();
  });

  it('读屏名与标题不一致、id 非法、高度非法都被拒', () => {
    expect(parseIframePanelDeclaration({ ...DECLARATION, a11yTitle: '面板' })).toBeNull();
    expect(parseIframePanelDeclaration({ ...DECLARATION, id: '../bad' })).toBeNull();
    expect(parseIframePanelDeclaration({ ...DECLARATION, maxHeight: 0 })).toBeNull();
  });

  it('声明列表按 order 稳定排序，重复 id 被拒', () => {
    const first = { ...DECLARATION, id: 'a', order: 2 };
    const second = { ...DECLARATION, id: 'b', order: 1 };
    expect(parseIframePanelDeclarations([first, second])?.map((item) => item.id)).toEqual([
      'b',
      'a',
    ]);
    expect(parseIframePanelDeclarations([first, { ...first }])).toBeNull();
  });

  it('slot/declared 事件用同一套声明', () => {
    const event = parseSlotDeclaredEvent({
      type: SLOT_DECLARED_EVENT,
      pluginId: 'sample-panel',
      declaration: DECLARATION,
    });
    expect(event?.declaration.id).toBe('sample-sidebar');
    expect(
      parseSlotDeclaredEvent({ type: 'plugins:state', pluginId: 'x', declaration: DECLARATION }),
    ).toBeNull();
  });
});

describe('设置声明与深链', () => {
  const declaration = {
    id: 'theme',
    group: '外观',
    schema: { type: 'string' },
    aliases: ['主题', '深色模式', '跟随系统'],
    description: '浅色、深色或跟随系统',
    requiresRestart: false,
    cannotOverride: false,
  };

  it('别名不足 3 条、说明超过 20 字被拒', () => {
    expect(parseSettingsDeclaration(declaration)?.id).toBe('theme');
    expect(parseSettingsDeclaration({ ...declaration, aliases: ['主题', '深色'] })).toBeNull();
    expect(parseSettingsDeclaration({ ...declaration, description: '说'.repeat(21) })).toBeNull();
  });

  it('深链 id 对到设置路由，允许设置键里的点', () => {
    expect(parseSettingsIndexEntry({ id: 'theme', route: '#/settings/theme' })?.id).toBe('theme');
    expect(
      parseSettingsIndexEntry({ id: 'reading.fontSize', route: '#/settings/reading.fontSize' })?.id,
    ).toBe('reading.fontSize');
    expect(parseSettingsIndexEntry({ id: 'theme', route: 'https://example.com' })).toBeNull();
  });

  it('整份设置声明与索引逐项校验并拒绝重复 id', () => {
    expect(parseSettingsDeclarations([declaration, { ...declaration, id: 'notify' }])).toHaveLength(
      2,
    );
    expect(parseSettingsDeclarations([declaration, { ...declaration }])).toBeNull();
    expect(parseSettingsIndex([{ id: 'theme', route: '#/settings/theme' }])).toHaveLength(1);
    expect(
      parseSettingsIndex([
        { id: 'theme', route: '#/settings/theme' },
        { id: 'theme', route: '#/settings/theme' },
      ]),
    ).toBeNull();
  });
});

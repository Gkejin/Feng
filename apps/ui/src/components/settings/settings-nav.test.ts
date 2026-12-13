import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PLUGIN_CATEGORY, SETTINGS_CATEGORIES, groupSections } from './SettingsNav';
import { PluginSectionNote } from './SettingsPage';

describe('设置目录的大类', () => {
  it('登记过的节按大类归组，顺序不变', () => {
    const names = SETTINGS_CATEGORIES.flatMap((group) => group.sections);
    const groups = groupSections(names);
    expect(groups.map((group) => group.name)).toEqual(
      SETTINGS_CATEGORIES.map((group) => group.name),
    );
    expect(groups.flatMap((group) => group.indexes)).toEqual(names.map((_, index) => index));
  });

  it('搬走的节不再登记：Gemini 网页版、记忆五组、资料库、插件开关', () => {
    const names = SETTINGS_CATEGORIES.flatMap((group) => group.sections);
    for (const moved of [
      'Gemini 网页版',
      '记忆',
      '记忆同步',
      '远程同步',
      '技能同步',
      '对话复查',
      '资料库',
      '插件',
    ]) {
      expect(names).not.toContain(moved);
    }
  });

  it('同一大类隔开出现时各成一组', () => {
    expect(groupSections(['成员', '外观', '分工规则']).map((group) => group.indexes)).toEqual([
      [0],
      [1],
      [2],
    ]);
  });

  it('Magpie 换模型、清理帮手对话和没登记的节归进「插件」，不论在页面哪里都排最后', () => {
    const groups = groupSections([
      '成员',
      'Magpie 换模型',
      '体检',
      '清理帮手对话',
      '提示词模板',
      '别的插件加的节',
    ]);
    expect(groups.map((group) => group.name)).toEqual([
      '成员与模型',
      '维护与模板',
      PLUGIN_CATEGORY,
    ]);
    expect(groups.at(-1)?.indexes).toEqual([1, 3, 5]);
  });

  it('插件都关着、页面里没有这些节时，「插件」大类不出现', () => {
    const groups = groupSections(['成员', '外观', '体检', '提示词模板']);
    expect(groups.map((group) => group.name)).not.toContain(PLUGIN_CATEGORY);
  });

  it('插件带来的节标题右边那行小字', () => {
    expect(renderToStaticMarkup(createElement(PluginSectionNote))).toBe(
      '<span class="settings-plugin-note">插件 · 在插件中心可以关掉</span>',
    );
  });
});

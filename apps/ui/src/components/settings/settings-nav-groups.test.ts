import { describe, expect, it } from 'vitest';
import { SETTINGS_CATEGORIES, groupSections } from './SettingsNav';

describe('设置目录的大类', () => {
  it('现在页面上的 18 节归成 6 个大类，顺序不变', () => {
    const names = SETTINGS_CATEGORIES.flatMap((group) => group.sections);
    const groups = groupSections(names);
    expect(groups.map((group) => group.name)).toEqual(
      SETTINGS_CATEGORIES.map((group) => group.name),
    );
    expect(groups.flatMap((group) => group.indexes)).toEqual(names.map((_, index) => index));
  });

  it('没登记的节（插件加的）归进最后一组；同一大类隔开出现时各成一组', () => {
    const last = SETTINGS_CATEGORIES[SETTINGS_CATEGORIES.length - 1]!.name;
    expect(groupSections(['体检', '插件自己的节']).map((group) => group.name)).toEqual([last]);
    expect(groupSections(['成员', '外观', '分工规则']).map((group) => group.indexes)).toEqual([
      [0],
      [1],
      [2],
    ]);
  });
});

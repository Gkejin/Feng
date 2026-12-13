import { describe, expect, it } from 'vitest';
import {
  pluginOfSettingGroup,
  pluginSettingPlaceText,
  requestPluginSetting,
  settingGroupsOf,
  takePluginSettingRequest,
} from './plugin-settings';

const groups = [
  { id: 'members' },
  { id: 'memory' },
  { id: 'memory-sync' },
  { id: 'knowledge' },
  { id: 'notify' },
  { id: 'review' },
];

describe('按插件取它自己的设置组', () => {
  it('记忆插件只拿到记忆那五组里有的，资料库只拿到资料库，别的插件什么都拿不到', () => {
    expect(settingGroupsOf('memory', groups).map((item) => item.id)).toEqual([
      'memory',
      'memory-sync',
      'review',
    ]);
    expect(settingGroupsOf('knowledge', groups).map((item) => item.id)).toEqual(['knowledge']);
    expect(settingGroupsOf('canvas', groups)).toEqual([]);
  });

  it('设置组归哪个插件：风本身的组不归哪个插件', () => {
    expect(pluginOfSettingGroup('memory-remote')).toBe('memory');
    expect(pluginOfSettingGroup('skills')).toBe('memory');
    expect(pluginOfSettingGroup('knowledge')).toBe('knowledge');
    expect(pluginOfSettingGroup('notify')).toBe('');
  });
});

describe('搜索结果行和待打开的那一项', () => {
  it('插件开着写在哪张页的设置里，关着写去插件中心打开', () => {
    expect(pluginSettingPlaceText('memory', true)).toBe('在记忆页 › 设置');
    expect(pluginSettingPlaceText('memory', false)).toBe('在记忆页（插件没开，去插件中心打开）');
    expect(pluginSettingPlaceText('knowledge', true)).toBe('在资料库 › 设置');
  });

  it('待打开的那一项只给对应的插件接一次', () => {
    requestPluginSetting('memory', 'memory.sync.auto');
    expect(takePluginSettingRequest('knowledge')).toBe('');
    expect(takePluginSettingRequest('memory')).toBe('memory.sync.auto');
    expect(takePluginSettingRequest('memory')).toBe('');
  });
});

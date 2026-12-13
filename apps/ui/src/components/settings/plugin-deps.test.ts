import { describe, expect, it } from 'vitest';
import { joinTitles, pluginsNeededBy, pluginsStoppedBy, type PluginDepEntry } from './plugin-deps';

const catalog: PluginDepEntry[] = [
  { pluginId: 'registry', title: '成员名册', requires: [] },
  { pluginId: 'dispatch', title: '派活', requires: ['registry'] },
  { pluginId: 'board', title: '任务中心', requires: ['dispatch'] },
  { pluginId: 'acp', title: '命令行驱动', requires: ['registry'] },
  { pluginId: 'chat', title: '对话', requires: [] },
];

const ids = (entries: readonly PluginDepEntry[]): string[] => entries.map((e) => e.pluginId);

describe('pluginsStoppedBy', () => {
  it('隔几层靠它的也算，按目录顺序列出', () => {
    expect(ids(pluginsStoppedBy(catalog, [], 'registry'))).toEqual(['dispatch', 'board', 'acp']);
  });

  it('已经关着的不算，也不顺着它往下找', () => {
    expect(ids(pluginsStoppedBy(catalog, ['dispatch'], 'registry'))).toEqual(['acp']);
  });

  it('没人靠它就是空的', () => {
    expect(pluginsStoppedBy(catalog, [], 'chat')).toEqual([]);
  });
});

describe('pluginsNeededBy', () => {
  it('只列关着的上游，隔几层的也算', () => {
    expect(ids(pluginsNeededBy(catalog, ['registry', 'dispatch', 'board'], 'board'))).toEqual([
      'registry',
      'dispatch',
    ]);
  });

  it('上游都开着就是空的', () => {
    expect(pluginsNeededBy(catalog, ['board'], 'board')).toEqual([]);
  });

  it('依赖绕成圈也能停下', () => {
    const loop: PluginDepEntry[] = [
      { pluginId: 'a', title: 'A', requires: ['b'] },
      { pluginId: 'b', title: 'B', requires: ['a'] },
    ];
    expect(ids(pluginsNeededBy(loop, ['a', 'b'], 'a'))).toEqual(['b']);
    expect(ids(pluginsStoppedBy(loop, [], 'a'))).toEqual(['b']);
  });
});

describe('joinTitles', () => {
  it('三个以内全写，多了只写前两个加个数', () => {
    expect(joinTitles(catalog.slice(0, 2))).toBe('「成员名册」「派活」');
    expect(joinTitles(catalog)).toBe('「成员名册」「派活」等 5 个');
  });
});

import { describe, expect, it } from 'vitest';
import { baseName, groupByFolder, groupByProject, sectionOf } from './folder-groups';

describe('记忆页左栏按文件夹分组', () => {
  it('规则按所在文件夹分组，最外层的一组没有文件夹名', () => {
    const groups = groupByFolder([
      { name: '通用记忆.md' },
      { name: '记忆/交付核验.md' },
      { name: '记忆/AI应用专属规则/Claude-Code.md' },
      { name: '记忆/测试与挑刺.md' },
    ]);
    expect(groups.map((group) => group.folder)).toEqual(['', '记忆', '记忆/AI应用专属规则']);
    expect(groups[1]?.items.map((item) => item.name)).toEqual([
      '记忆/交付核验.md',
      '记忆/测试与挑刺.md',
    ]);
    expect(baseName('记忆/AI应用专属规则/Claude-Code.md')).toBe('Claude-Code.md');
    expect(baseName('通用记忆.md')).toBe('通用记忆.md');
  });

  it('项目资料按项目分组，显示项目里的位置；不在「项目」下的单列一组', () => {
    const groups = groupByProject(
      [
        { name: '项目/风/方案/总体.md' },
        { name: '项目/风/待办.md' },
        { name: '项目/发票帮填/说明.md' },
        { name: '项目/说明.md' },
        { name: 'README.md' },
      ],
      '项目',
    );
    expect(groups.map((group) => group.project)).toEqual(['风', '发票帮填', '项目', '']);
    expect(groups[0]?.items.map((entry) => entry.label)).toEqual(['方案/总体.md', '待办.md']);
    expect(groups[2]?.items.map((entry) => entry.label)).toEqual(['说明.md']);
    expect(groups[3]?.items.map((entry) => entry.label)).toEqual(['README.md']);
  });
});

describe('规则归哪一格', () => {
  it('核心记忆不管在最外层还是挪进「记忆」，都归「通用记忆」', () => {
    expect(sectionOf({ name: '通用记忆.md', isCore: true })).toBe('');
    expect(sectionOf({ name: '记忆/通用记忆.md', isCore: true })).toBe('');
  });

  it('别的最外层文件归「通用记忆」，其余照第一层文件夹名', () => {
    expect(sectionOf({ name: 'CLAUDE.md' })).toBe('');
    expect(sectionOf({ name: '记忆/交付核验.md' })).toBe('记忆');
    expect(sectionOf({ name: '记忆/AI应用专属规则/Claude-Code.md', isCore: false })).toBe('记忆');
    expect(sectionOf({ name: '经验/索引.md' })).toBe('经验');
  });
});

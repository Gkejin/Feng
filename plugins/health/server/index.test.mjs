// 覆盖：plugins/health/server 的没装上的插件体检行
import { describe, expect, it } from 'vitest';
import { failedPluginRows, pluginStatusRows } from './index.mjs';

describe('体检列出没装上的插件', () => {
  it('按状态服务里编号、原因、时间各出一行,原因原文带进结果', () => {
    const rows = pluginStatusRows({
      failures: [
        {
          id: 'worktrees',
          reason: '插件 worktrees 装载超时',
          at: 1_700_000_000_000,
          retried: true,
        },
      ],
      plugins: ['health'],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('plugin-worktrees');
    expect(rows[0].label).toBe('没装上的插件：worktrees');
    expect(rows[0].status).toBe('有问题');
    expect(rows[0].line).toContain('插件 worktrees 装载超时');
    expect(rows[0].line).toContain('2023');
    expect(typeof rows[0].fix).toBe('string');
  });

  it('没有失败项就不出行,坏数据不炸体检', () => {
    expect(pluginStatusRows({ failures: [] })).toEqual([]);
    expect(pluginStatusRows(null)).toEqual([]);
    expect(failedPluginRows({ failures: [{ id: '' }] })).toEqual([]);
  });
});

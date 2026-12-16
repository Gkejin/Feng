import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  definitionOf,
  isSettingsDeclarationsView,
  type SettingsDeclarationsView,
} from '../../packages/contracts/src/index';

interface SettingsPluginModule {
  readonly SETTINGS_DECLARATIONS_VIEW: SettingsDeclarationsView;
}

const clientSource = fileURLToPath(
  new URL('../../plugins/settings/client/index.mjs', import.meta.url),
);

describe('设置插件声明', () => {
  it('服务端声明完整分组与深链索引，每组一级项不超过五项', async () => {
    const module = (await import(
      // @ts-expect-error 插件入口是普通 .mjs，没有单独的声明文件。
      '../../plugins/settings/server/index.mjs'
    )) as SettingsPluginModule;
    const view = module.SETTINGS_DECLARATIONS_VIEW;
    expect(isSettingsDeclarationsView(view)).toBe(true);
    expect(view.groups.map((group) => group.group)).toEqual([
      '成员',
      '记忆',
      '记忆同步',
      '远程同步',
      '技能同步',
      '对话复查',
      '会话',
      '外观',
      '阅读',
      '通知',
      '安全',
      '备份',
      '通用',
      '随手记',
      '任务日记',
      '资料库',
    ]);
    for (const group of view.groups) {
      const schema = group.schema as { properties?: Record<string, unknown> };
      // 一级项是页面上直接看得到的；收进「高级」折叠里的不算。
      const direct = Object.keys(schema.properties ?? {}).filter(
        (key) => definitionOf(key)?.advanced !== true,
      );
      expect(direct.length).toBeLessThanOrEqual(5);
    }
    const general = view.groups.find((group) => group.id === 'general');
    const generalSchema = general?.schema as { properties?: Record<string, unknown> };
    expect(Object.keys(generalSchema.properties ?? {})).not.toContain('sidebar.pluginOrder');
    expect(Object.keys(generalSchema.properties ?? {})).toContain('plugins.disabled');
    expect(view.index.map((entry) => entry.id)).not.toContain('sidebar.pluginOrder');
    expect(view.index.map((entry) => entry.id)).toContain('plugins.disabled');
    expect(view.index.map((entry) => entry.id)).toContain('reading.fontSize');
    expect(view.index).toContainEqual({
      id: 'reading.fontSize',
      route: '#/settings/reading.fontSize',
    });
  });

  it('客户端只写描述，不碰宿主接口', async () => {
    const source = await readFile(clientSource, 'utf8');
    expect(source).toContain('CLIENT_DESCRIPTIONS');
    expect(source).not.toContain('fengApp');
    expect(source).not.toContain('React');
  });
});

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MEMBER_PLUGINS } from '@feng/contracts';
import { describe, expect, it } from 'vitest';
import {
  busyCountOf,
  categoryOf,
  MEMBER_PLUGIN_MEMBERS,
  stopAskText,
  stopConfirmLabel,
  filterRows,
  groupRows,
  nextDisabled,
  openedNoticeText,
  openedPlace,
  PLACEHOLDER_ICON,
  PLUGIN_DETAIL_SETTINGS,
  PLUGIN_ICONS,
  pluginIconOf,
  memberOfPlugin,
  switchFailureText,
  withCoreApp,
  type CatalogRow,
} from './model';

const row = (pluginId: string, title: string, category?: string, summary?: string): CatalogRow => ({
  pluginId,
  title,
  requires: [],
  ...(category === undefined ? {} : { category }),
  ...(summary === undefined ? {} : { summary }),
});

describe('插件中心分类', () => {
  it('清单写了分类的照写的归；没写的、写了不认得的归「其他」；基础插件归「随风一起」', () => {
    expect(categoryOf(row('canvas', '画布', '工作台'))).toBe('工作台');
    expect(categoryOf(row('member-marvis', 'Marvis 成员', '成员'))).toBe('成员');
    expect(categoryOf(row('my-own', '自己装的'))).toBe('其他');
    expect(categoryOf(row('odd', '怪分类', '杂项'))).toBe('其他');
    expect(categoryOf(row('dispatch', '派活', '工作台'))).toBe('随风一起');
    expect(categoryOf(row('core', '主程序'))).toBe('随风一起');
  });

  it('分组照固定顺序，空组不出，「其他」有才出、排在开发用前面', () => {
    const rows = [
      row('leak-check', '卸载检查', '开发用'),
      row('dispatch', '派活'),
      row('canvas', '画布', '工作台'),
      row('my-own', '自己装的'),
      row('gemini-bridge', 'Gemini 网页版', '接外部服务'),
    ];
    expect(groupRows(rows).map((group) => group.name)).toEqual([
      '工作台',
      '接外部服务',
      '其他',
      '开发用',
      '随风一起',
    ]);
    expect(
      groupRows(rows.filter((item) => item.pluginId !== 'my-own')).map((g) => g.name),
    ).not.toContain('其他');
  });

  it('分类里照规格先后：工作台是记忆管理、资料库、画布、定时任务；表外的排后面按名字', () => {
    const rows = [
      row('schedule', '定时任务', '工作台'),
      row('my-tool', '自己的工具', '工作台'),
      row('canvas', '画布', '工作台'),
      row('knowledge', '资料库', '工作台'),
      row('another', '另一个', '工作台'),
      row('memory', '记忆管理', '工作台'),
    ];
    expect(groupRows(rows)[0]?.rows.map((item) => item.pluginId)).toEqual([
      'memory',
      'knowledge',
      'canvas',
      'schedule',
      'another',
      'my-tool',
    ]);
    const members = [
      row('member-feng', '风成员', '成员'),
      row('member-claude', 'Claude Code 成员', '成员'),
      row('member-antigravity', 'Antigravity 命令行成员', '成员'),
    ];
    expect(groupRows(members)[0]?.rows.map((item) => item.pluginId)).toEqual([
      'member-antigravity',
      'member-claude',
      'member-feng',
    ]);
  });

  it('目录里没有主程序时补上一行', () => {
    expect(withCoreApp([row('canvas', '画布')]).map((item) => item.pluginId)).toEqual([
      'canvas',
      'core',
    ]);
  });
});

describe('插件中心搜索', () => {
  const rows = [
    row('canvas', '画布', '工作台', '一块能放文字和图片的白板'),
    row('memory', '记忆管理', '工作台', '管规则和便签'),
  ];

  it('按名字和一句说明筛，不分大小写，空词不筛', () => {
    expect(filterRows(rows, '白板').map((item) => item.pluginId)).toEqual(['canvas']);
    expect(filterRows(rows, '记忆').map((item) => item.pluginId)).toEqual(['memory']);
    expect(filterRows(rows, '  ')).toHaveLength(2);
    expect(filterRows(rows, '没有这个')).toEqual([]);
  });
});

describe('打开以后那条提示', () => {
  it('三类各说各的去处', () => {
    expect(openedNoticeText('画布', openedPlace('canvas'))).toBe(
      '已打开「画布」，入口在左栏插件组最下面',
    );
    expect(openedNoticeText('项目', openedPlace('projects'))).toBe(
      '已打开「项目」，入口在左栏插件组最下面',
    );
    expect(openedNoticeText('清理帮手对话', openedPlace('session-cleanup'))).toBe(
      '已打开「清理帮手对话」，设置在它的详情里',
    );
    expect(openedNoticeText('Marvis 成员', openedPlace('member-marvis'))).toBe(
      '已打开「Marvis 成员」，在设置页「成员」里',
    );
  });

  it('开发用和别的没有去处，不出提示', () => {
    expect(openedPlace('leak-check')).toBeNull();
    expect(openedNoticeText('卸载检查', openedPlace('leak-check'))).toBe('');
  });
});

describe('开关写盘', () => {
  it('关的放进停用表，开的拿出来，连带的一起', () => {
    expect(nextDisabled(['a'], ['b', 'c'], true)).toEqual(['a', 'b', 'c']);
    expect(nextDisabled(['a', 'b', 'c'], ['b', 'c'], false)).toEqual(['a']);
    expect(nextDisabled(['a'], ['a'], true)).toEqual(['a']);
  });

  it('写不上那句：开写「没打开」，关写「没关掉」，原因末尾的句号不重复', () => {
    expect(switchFailureText(false, '设置文件被占用。')).toBe('没打开：设置文件被占用');
    expect(switchFailureText(true, '')).toBe('没关掉：设置没存上');
  });
});

describe('关成员插件前看它手上的活', () => {
  it('按插件管的成员把在做的件数加起来，不是成员插件为 0', () => {
    const running = { antigravity: 1, 'antigravity-claude': 2, claude: 3 };
    expect(busyCountOf('member-antigravity', running)).toBe(3);
    expect(busyCountOf('member-claude', running)).toBe(3);
    expect(busyCountOf('member-codex', running)).toBe(0);
    expect(busyCountOf('canvas', running)).toBe(0);
  });

  it('手上有活、有连带分开说，都有时一起说；按钮按有没有连带写', () => {
    expect(stopAskText('Marvis 成员', 2, [], '')).toBe(
      '「Marvis 成员」手上还有 2 件在做，关掉会停下这些活',
    );
    expect(stopAskText('派活', 0, [{ title: '任务中心' }], '「任务中心」')).toBe(
      '「任务中心」靠「派活」，关掉它会跟着停',
    );
    expect(stopAskText('风', 1, [{ title: 'X' }], '「X」')).toBe(
      '「风」手上还有 1 件在做，关掉会停下这些活；「X」靠「风」，关掉它会跟着停',
    );
    expect(stopConfirmLabel(0)).toBe('仍然关掉');
    expect(stopConfirmLabel(2)).toBe('一起关掉 3 个');
  });

  it('表里的成员编号在对应插件源码里都找得到，成员插件也都登记了', () => {
    const plugins = fileURLToPath(new URL('../../../../../plugins/', import.meta.url));
    const memberPlugins = readdirSync(plugins).filter(
      (name) => name.startsWith('member-') && name !== 'member-registry',
    );
    expect(Object.keys(MEMBER_PLUGIN_MEMBERS).sort()).toEqual(memberPlugins.sort());
    const sourceOf = (dir: string): string =>
      readdirSync(dir, { withFileTypes: true })
        .map((entry) => {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) {
            return entry.name === 'node_modules' || entry.name === 'dist' ? '' : sourceOf(full);
          }
          return /\.(mjs|ts)$/u.test(entry.name) ? readFileSync(full, 'utf8') : '';
        })
        .join('\n');
    for (const [pluginId, members] of Object.entries(MEMBER_PLUGIN_MEMBERS)) {
      const source = sourceOf(join(plugins, pluginId));
      const contracted = MEMBER_PLUGINS[pluginId];
      if (contracted !== undefined) {
        // 成员对照在契约里只有一份，插件按自己的编号从契约取（membersOfPlugin），源码里不再写成员编号。
        expect(members, `${pluginId} 和契约 MEMBER_PLUGINS 对不上`).toEqual(contracted);
        expect(source, `${pluginId} 要从契约取成员编号`).toContain('membersOfPlugin(PLUGIN_ID)');
        expect(source, `${pluginId} 的 PLUGIN_ID`).toContain(`PLUGIN_ID = '${pluginId}'`);
        continue;
      }
      // 契约里没有的（如 Marvis 自己经消息登记）照旧在源码里找编号。
      for (const memberId of members)
        expect(source, `${pluginId} 里找 ${memberId}`).toContain(`'${memberId}'`);
    }
  });
});

describe('插件自己的图标（走查 82）', () => {
  const root = fileURLToPath(new URL('../../../../../', import.meta.url));

  it('表里的图标和插件 app.page 里写的一样：插件关着时插件中心照样画得出它的图标', () => {
    const plugins = join(root, 'plugins');
    for (const pluginId of readdirSync(plugins)) {
      let source: string;
      try {
        source = readFileSync(join(plugins, pluginId, 'client', 'ui', 'index.ts'), 'utf8');
      } catch {
        continue;
      }
      if (!source.includes("slot: 'app.page'")) continue;
      const declared = /icon: '([^']+)'/u.exec(source)?.[1];
      if (declared === undefined) continue;
      expect(PLUGIN_ICONS[pluginId], `${pluginId} 的图标`).toBe(declared);
    }
  });

  it('记忆和定时两条入口在 App.tsx 里写图标，表里照抄', () => {
    const app = readFileSync(join(root, 'apps/ui/src/App.tsx'), 'utf8');
    expect(app).toMatch(
      new RegExp(`label: '记忆管理',\\s*icon: '${PLUGIN_ICONS['memory'] ?? ''}'`, 'u'),
    );
    expect(app).toMatch(
      new RegExp(`label: '定时任务',\\s*icon: '${PLUGIN_ICONS['schedule'] ?? ''}'`, 'u'),
    );
  });

  it('没有自己图标的插件统一用占位符号，不编图标', () => {
    expect(pluginIconOf('magpie-agent')).toBe(PLACEHOLDER_ICON);
    expect(pluginIconOf('别人装的插件')).toBe(PLACEHOLDER_ICON);
    expect(pluginIconOf('canvas')).toBe('board');
  });

  it('成员插件按它管的第一个成员找官方图标', () => {
    expect(memberOfPlugin('member-antigravity')).toBe('antigravity');
    expect(memberOfPlugin('canvas')).toBe('');
  });

  it('Magpie 换模型和清理帮手对话的设置在详情里，打开后去处是详情', () => {
    for (const pluginId of PLUGIN_DETAIL_SETTINGS) {
      expect(openedPlace(pluginId)).toEqual({ kind: 'detail', pluginId });
    }
  });
});

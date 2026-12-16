import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SideFoot, type SideShortcut } from './ShellParts';
import { movePluginEntry, readPluginOrder, sortPluginEntries } from './sidebar-order';

const ids = (entries: readonly { readonly id: string }[]): readonly string[] =>
  entries.map((entry) => entry.id);
const of = (...list: string[]) => list.map((id) => ({ id }));

describe('左栏插件组排序', () => {
  it('顺序一个都没写：照原来左栏的顺序，Gemini 排在画布后面，别的新入口再往后', () => {
    const entries = of(
      'page:gemini-bridge',
      'extra',
      'page:canvas',
      'knowledge',
      'schedule',
      'memory',
    );
    expect(ids(sortPluginEntries(entries, []))).toEqual([
      'memory',
      'schedule',
      'knowledge',
      'page:canvas',
      'page:gemini-bridge',
      'extra',
    ]);
  });

  it('按写下的顺序排，顺序里没有的新开入口排末尾', () => {
    const entries = of('memory', 'schedule', 'page:canvas', 'new-one');
    expect(ids(sortPluginEntries(entries, ['page:canvas', 'memory', 'schedule']))).toEqual([
      'page:canvas',
      'memory',
      'schedule',
      'new-one',
    ]);
  });

  it('关过再开回原位置：顺序里记着它，开回来就排回那里', () => {
    const order = ['page:canvas', 'memory', 'schedule'];
    expect(ids(sortPluginEntries(of('page:canvas', 'schedule'), order))).toEqual([
      'page:canvas',
      'schedule',
    ]);
    expect(ids(sortPluginEntries(of('schedule', 'memory', 'page:canvas'), order))).toEqual(order);
  });

  it('定时任务、资料库改成整页后编号变成 page:<插件>：存过的旧编号和默认顺序照旧算数', () => {
    const entries = of('page:knowledge', 'page:canvas', 'page:schedule', 'memory');
    expect(ids(sortPluginEntries(entries, ['schedule', 'page:canvas', 'memory']))).toEqual([
      'page:schedule',
      'page:canvas',
      'memory',
      'page:knowledge',
    ]);
    expect(ids(sortPluginEntries(of('page:schedule', 'memory'), []))).toEqual([
      'memory',
      'page:schedule',
    ]);
  });

  it('挪过一次以后旧编号不再插回去，只留新的', () => {
    const shown = ['page:schedule', 'memory'];
    expect(movePluginEntry(shown, ['schedule', 'memory'], 'memory', 'up')).toEqual([
      'memory',
      'page:schedule',
    ]);
  });

  it('必备组的入口不进插件组，顺序里写了也不认', () => {
    const entries = of('settings', 'page:task-board', 'memory', 'plugin-center');
    expect(ids(sortPluginEntries(entries, ['settings', 'memory']))).toEqual(['memory']);
    expect(readPluginOrder(['settings', 'memory', 'memory', 3, '', 'page:task-board'])).toEqual([
      'memory',
    ]);
    expect(readPluginOrder('memory')).toEqual([]);
  });
});

describe('左栏插件组挪位置', () => {
  const shown = ['memory', 'schedule', 'page:canvas'];

  it('上移、下移、移到最上、移到最下', () => {
    expect(movePluginEntry(shown, shown, 'schedule', 'up')).toEqual([
      'schedule',
      'memory',
      'page:canvas',
    ]);
    expect(movePluginEntry(shown, shown, 'schedule', 'down')).toEqual([
      'memory',
      'page:canvas',
      'schedule',
    ]);
    expect(movePluginEntry(shown, shown, 'page:canvas', 'top')).toEqual([
      'page:canvas',
      'memory',
      'schedule',
    ]);
    expect(movePluginEntry(shown, shown, 'memory', 'bottom')).toEqual([
      'schedule',
      'page:canvas',
      'memory',
    ]);
  });

  it('到顶、到底再挪不动，不认得的也不动', () => {
    expect(movePluginEntry(shown, shown, 'memory', 'up')).toBeNull();
    expect(movePluginEntry(shown, shown, 'memory', 'top')).toBeNull();
    expect(movePluginEntry(shown, shown, 'page:canvas', 'down')).toBeNull();
    expect(movePluginEntry(shown, shown, 'page:canvas', 'bottom')).toBeNull();
    expect(movePluginEntry(shown, shown, 'settings', 'up')).toBeNull();
  });

  it('关着的插件挪完还留在原来那个邻居后面，开回来回原位', () => {
    const order = ['memory', 'knowledge', 'schedule', 'page:canvas'];
    const next = movePluginEntry(shown, order, 'page:canvas', 'top');
    expect(next).toEqual(['page:canvas', 'memory', 'knowledge', 'schedule']);
    expect(
      ids(sortPluginEntries(of('memory', 'schedule', 'page:canvas', 'knowledge'), next ?? [])),
    ).toEqual(['page:canvas', 'memory', 'knowledge', 'schedule']);
  });
});

describe('左栏底两组的样子', () => {
  const entry = (id: string, label: string): SideShortcut => ({
    id,
    label,
    icon: 'settings',
    testId: `open-${id}`,
    onOpen: () => undefined,
  });
  const essentials = [entry('plugin-center', '插件中心'), entry('settings', '设置')];

  it('插件组有东西：插件组在上、分隔线、必备组在下，各是一个有名字的 list', () => {
    const html = renderToStaticMarkup(
      createElement(SideFoot, { groups: { plugins: [entry('memory', '记忆管理')], essentials } }),
    );
    expect(html).toContain('aria-label="插件入口"');
    expect(html).toContain('side-foot-divider');
    expect(html.indexOf('插件入口')).toBeLessThan(html.indexOf('side-foot-divider'));
    expect(html.indexOf('side-foot-divider')).toBeLessThan(html.indexOf('必备入口'));
    expect(html.indexOf('插件中心')).toBeLessThan(html.indexOf('设置'));
  });

  it('插件组一个都没有：整组和分隔线都不出，只剩必备组', () => {
    const html = renderToStaticMarkup(
      createElement(SideFoot, { groups: { plugins: [], essentials } }),
    );
    expect(html).not.toContain('插件入口');
    expect(html).not.toContain('side-foot-divider');
    expect(html).toContain('aria-label="必备入口"');
  });

  it('插件报了有问题：入口右边出警示小点，读屏念「Gemini 网页版，连接有问题」；没问题不出', () => {
    const source = (alert: string) => ({ getAlert: () => alert, subscribe: () => () => undefined });
    const html = renderToStaticMarkup(
      createElement(SideFoot, {
        groups: {
          plugins: [
            { ...entry('page:gemini-bridge', 'Gemini 网页版'), alert: source('连接有问题') },
            { ...entry('page:canvas', '画布'), alert: source('') },
          ],
          essentials,
        },
      }),
    );
    expect(html).toContain('aria-label="Gemini 网页版，连接有问题"');
    expect(html.match(/class="side-foot-alert"/g)?.length).toBe(1);
  });
});

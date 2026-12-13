import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SideFoot, type SideShortcut } from './ShellParts';
import {
  commitOrder,
  dropGap,
  edgeAnnouncement,
  gapToIndex,
  keyMove,
  moveAnnouncement,
} from './SideFootReorder';
import { movePluginEntry, moveToIndex } from './sidebar-order';

const key = (name: string, alt = true) => ({
  key: name,
  altKey: alt,
  ctrlKey: false,
  shiftKey: false,
  metaKey: false,
});

describe('键盘排插件组', () => {
  const shown = ['memory', 'schedule', 'page:canvas'];

  it('Alt+↑/↓ 挪一位，挪完念新位置', () => {
    expect(keyMove(key('ArrowUp'))).toBe('up');
    expect(keyMove(key('ArrowDown'))).toBe('down');
    expect(movePluginEntry(shown, shown, 'page:canvas', 'up')).toEqual([
      'memory',
      'page:canvas',
      'schedule',
    ]);
    expect(moveAnnouncement('画布', 2, 4)).toBe('「画布」移到第 2 位，插件组共 4 个');
  });

  it('不按 Alt、或带了别的修饰键都不认', () => {
    expect(keyMove(key('ArrowUp', false))).toBeNull();
    expect(keyMove({ ...key('ArrowDown'), ctrlKey: true })).toBeNull();
    expect(keyMove(key('ArrowLeft'))).toBeNull();
  });

  it('到顶到底不动，念「已经在插件组最上面/最下面」', () => {
    expect(movePluginEntry(shown, shown, 'memory', 'up')).toBeNull();
    expect(movePluginEntry(shown, shown, 'page:canvas', 'down')).toBeNull();
    expect(edgeAnnouncement('up')).toBe('已经在插件组最上面');
    expect(edgeAnnouncement('bottom')).toBe('已经在插件组最下面');
  });
});

describe('拖拽落点', () => {
  const rows = [
    { top: 0, bottom: 32 },
    { top: 32, bottom: 64 },
    { top: 64, bottom: 96 },
  ];

  it('按每项中线算缝，缝换成挪完以后的位置', () => {
    expect(dropGap(5, rows, 104)).toBe(0);
    expect(dropGap(40, rows, 104)).toBe(1);
    expect(dropGap(90, rows, 104)).toBe(3);
    // 第 0 项拖到最后一个缝：挪完在第 2 位。
    expect(gapToIndex(0, 3)).toBe(2);
    expect(moveToIndex(['a', 'b', 'c'], ['a', 'b', 'c'], 'a', gapToIndex(0, 3))).toEqual([
      'b',
      'c',
      'a',
    ]);
  });

  it('拖到分隔线以下（必备组那边）没有落点，松手回原位', () => {
    expect(dropGap(104, rows, 104)).toBeNull();
    expect(dropGap(200, rows, 104)).toBeNull();
    // 原地松手也不算挪。
    expect(moveToIndex(['a', 'b'], ['a', 'b'], 'a', gapToIndex(0, 1))).toBeNull();
  });
});

describe('写顺序', () => {
  it('写上了：按新顺序显示，写进设置的就是新顺序', async () => {
    const shown: (readonly string[] | null)[] = [];
    const save = vi.fn(() => Promise.resolve());
    const ok = await commitOrder({
      previous: null,
      next: ['b', 'a'],
      save,
      show: (order) => shown.push(order),
      fail: () => undefined,
    });
    expect(ok).toBe(true);
    expect(save).toHaveBeenCalledWith(['b', 'a']);
    expect(shown).toEqual([['b', 'a']]);
  });

  it('写不上：排回原来的顺序，提示条写「左栏顺序没存上：<原因>」', async () => {
    const shown: (readonly string[] | null)[] = [];
    const fail = vi.fn();
    const ok = await commitOrder({
      previous: ['a', 'b'],
      next: ['b', 'a'],
      save: () => Promise.reject(new Error('设置文件被占用')),
      show: (order) => shown.push(order),
      fail,
    });
    expect(ok).toBe(false);
    expect(shown).toEqual([
      ['b', 'a'],
      ['a', 'b'],
    ]);
    expect(fail).toHaveBeenCalledWith('左栏顺序没存上：设置文件被占用');
  });
});

describe('必备组不能排', () => {
  const entry = (id: string, label: string): SideShortcut => ({
    id,
    label,
    icon: 'settings',
    testId: `open-${id}`,
    onOpen: () => undefined,
  });

  it('插件组有手柄和播报区，必备组没有手柄', () => {
    const html = renderToStaticMarkup(
      createElement(SideFoot, {
        groups: {
          plugins: [entry('memory', '记忆管理'), entry('schedule', '定时任务')],
          essentials: [entry('plugin-center', '插件中心'), entry('settings', '设置')],
          pluginOrder: [],
          saveOrder: () => Promise.resolve(),
        },
      }),
    );
    const essentials = html.slice(html.indexOf('必备入口'));
    expect(html.slice(0, html.indexOf('必备入口'))).toContain('side-foot-handle');
    expect(essentials).not.toContain('side-foot-handle');
    expect(html).toContain('role="status"');
  });
});

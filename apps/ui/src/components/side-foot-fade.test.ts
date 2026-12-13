import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  SideFootButton,
  sideFootChanges,
  withLeavingEntries,
  type SideShortcut,
} from './ShellParts';

const entry = (id: string): SideShortcut => ({
  id,
  label: id,
  icon: 'puzzle',
  testId: `open-${id}`,
  onOpen: () => undefined,
});

describe('插件组入口开关时淡入淡出', () => {
  it('认出被移走的（带原位置）和新出现的', () => {
    const before = [entry('memory'), entry('canvas'), entry('schedule')];
    const after = [entry('memory'), entry('schedule'), entry('knowledge')];
    const { gone, added } = sideFootChanges(before, after);
    expect(gone.map(({ item, index }) => [item.id, index])).toEqual([['canvas', 1]]);
    expect(added).toEqual(['knowledge']);
  });

  it('淡出的插回原来的位置；又开回来的不重复', () => {
    const items = [entry('memory'), entry('schedule')];
    const leaving = [{ item: entry('canvas'), index: 1 }];
    expect(withLeavingEntries(items, leaving).map((item) => item.id)).toEqual([
      'memory',
      'canvas',
      'schedule',
    ]);
    const back = [entry('memory'), entry('canvas'), entry('schedule')];
    expect(withLeavingEntries(back, leaving).map((item) => item.id)).toEqual([
      'memory',
      'canvas',
      'schedule',
    ]);
    expect(withLeavingEntries([], [{ item: entry('canvas'), index: 3 }]).map((i) => i.id)).toEqual([
      'canvas',
    ]);
  });

  it('淡出的按钮点不了、读屏不念、测试编号也摘掉；淡入的只加样式', () => {
    const leaving = renderToStaticMarkup(
      createElement(SideFootButton, { item: entry('canvas'), phase: 'leaving' }),
    );
    expect(leaving).toContain('is-leaving');
    expect(leaving).toContain('disabled');
    expect(leaving).toContain('aria-hidden="true"');
    expect(leaving).toContain('tabindex="-1"');
    expect(leaving).not.toContain('data-testid="open-canvas"');
    const entering = renderToStaticMarkup(
      createElement(SideFootButton, { item: entry('canvas'), phase: 'entering' }),
    );
    expect(entering).toContain('is-entering');
    expect(entering).toContain('data-testid="open-canvas"');
    expect(entering).not.toContain('disabled');
  });
});

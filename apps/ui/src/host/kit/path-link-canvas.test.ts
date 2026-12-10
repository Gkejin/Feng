import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RuntimeProvider } from '../react';
import type { HostRuntime } from '../runtime';
import { placeItemShown, useCanvasPluginOn } from './path-link';
import { createStore } from './store';

function Probe() {
  return createElement('span', null, useCanvasPluginOn() ? '开' : '关');
}

function withStatus(status: Record<string, string>): string {
  const runtime = { store: createStore(() => ({ status })) } as unknown as HostRuntime;
  return renderToStaticMarkup(
    createElement(RuntimeProvider, { runtime, children: createElement(Probe) }),
  );
}

describe('路径菜单的「放进画布」跟着画布插件开关走', () => {
  it('图片路径、画布开着才出；画布关着或不是图片都不出', () => {
    expect(placeItemShown('D:/产出/销量图.png', true)).toBe(true);
    expect(placeItemShown('D:/产出/销量图.png', false)).toBe(false);
    expect(placeItemShown('D:/产出/报告.html', true)).toBe(false);
  });

  it('开关读宿主运行时里的插件状态：active 算开，没装、没开、装失败都算关', () => {
    expect(withStatus({ canvas: 'active' })).toContain('开');
    expect(withStatus({ canvas: 'inactive' })).toContain('关');
    expect(withStatus({ canvas: 'failed' })).toContain('关');
    expect(withStatus({})).toContain('关');
  });

  it('没有宿主运行时（单测里单独画路径）时当作画布没开，不出「放进画布」，也不报错', () => {
    expect(renderToStaticMarkup(createElement(Probe))).toContain('关');
  });
});

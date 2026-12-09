import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NoPluginPanel, OPEN_PLUGIN_CENTER_EVENT, requestPluginCenter } from './NoPluginPanel';

describe('「这次没打开插件」卡', () => {
  it('按钮写「打开插件中心」，不再指向设置页里已搬走的插件开关表', () => {
    const html = renderToStaticMarkup(createElement(NoPluginPanel));
    expect(html).toContain('打开插件中心');
    expect(html).not.toContain('看看插件设置');
    expect(html).not.toContain('#/settings');
  });

  it('点了发出打开插件中心的事件', () => {
    const target = new EventTarget();
    let opened = 0;
    target.addEventListener(OPEN_PLUGIN_CENTER_EVENT, () => {
      opened += 1;
    });
    requestPluginCenter(target);
    expect(opened).toBe(1);
  });
});

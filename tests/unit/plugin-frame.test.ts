import { describe, expect, it } from 'vitest';
import { PLUGIN_FRAME_TIMEOUT_MS, frameAttributes } from '../../apps/ui/src/components/PluginFrame';
import { PLUGIN_IFRAME_CSP, type IframePanelDeclaration } from '../../packages/contracts/src/index';

const declaration: IframePanelDeclaration = {
  id: 'sample-sidebar',
  pluginId: 'sample-panel',
  slot: 'sidebar.panel',
  title: '示例面板',
  a11yTitle: '示例面板',
  url: 'plugin://sample-panel/client/index.mjs',
  maxHeight: 320,
  order: 10,
};

describe('插件 iframe 壳', () => {
  it('sandbox 只有 allow-scripts，绝不加 allow-same-origin', () => {
    const attrs = frameAttributes(declaration);
    expect(attrs.sandbox).toBe('allow-scripts');
    expect(attrs.sandbox).not.toContain('allow-same-origin');
  });

  it('title 用读屏名，referrer 不外带，src 指向插件自己的 origin', () => {
    const attrs = frameAttributes(declaration);
    expect(attrs.title).toBe('示例面板');
    expect(attrs.referrerPolicy).toBe('no-referrer');
    expect(attrs.src).toBe('plugin://sample-panel/client/index.mjs');
  });

  it('高度上限走声明里的值', () => {
    expect(frameAttributes(declaration).maxHeight).toBe(320);
  });

  it('iframe 文档 CSP 禁对象、禁外连、禁 base 与 frame 嵌套，脚本只放行本来源', () => {
    for (const directive of [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "connect-src 'none'",
    ]) {
      expect(PLUGIN_IFRAME_CSP).toContain(directive);
    }
    expect(PLUGIN_IFRAME_CSP).not.toContain("script-src 'unsafe-inline'");
  });

  it('白屏兜底是 3 秒', () => {
    expect(PLUGIN_FRAME_TIMEOUT_MS).toBe(3000);
  });
});

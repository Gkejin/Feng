import { describe, expect, it } from 'vitest';
import {
  buildTokenStyle,
  createThemeReporter,
  themeTokensFor,
} from '../../apps/ui/src/theme-injection';
import { scaleLength } from '../../apps/ui/src/components/settings/theme-settings';
import type { Theme } from '../../tests/e2e/helpers/appWindow';
import { readThemeCss } from './helpers/theme-css';

const tokensCss = readThemeCss();

describe('主题令牌注入', () => {
  it.each(['light', 'dark'] as const)('%s 令牌表带 --pa- 前缀且含字体令牌', (theme) => {
    const tokens = themeTokensFor(tokensCss, theme);
    expect(tokens['--pa-c-canvas']).toBeTruthy();
    expect(tokens['--pa-font-sans']).toContain('Segoe UI');
    expect(tokens['--pa-text-base']).toBeTruthy();
    expect(tokens['--pa-radius-md']).toBeTruthy();
  });

  it('三套主题包各自下发完整令牌，不只切明暗', () => {
    const eye = themeTokensFor(tokensCss, 'light', 'eye-care');
    const paper = themeTokensFor(tokensCss, 'light', 'paper');
    const ink = themeTokensFor(tokensCss, 'dark', 'ink');
    expect(paper['--pa-c-canvas']).not.toBe(eye['--pa-c-canvas']);
    expect(ink['--pa-c-canvas']).not.toBe(eye['--pa-c-canvas']);
    expect(buildTokenStyle(tokensCss, 'light', 'paper')).toContain(
      `--pa-c-canvas: ${paper['--pa-c-canvas']};`,
    );
  });

  it('浅深两套的画布色不同', () => {
    expect(themeTokensFor(tokensCss, 'light')['--pa-c-canvas']).not.toBe(
      themeTokensFor(tokensCss, 'dark')['--pa-c-canvas'],
    );
  });

  it('style 块有 id、只挂在 :root 上，插件不用先对上属性；切换只换值不换 iframe', () => {
    const light = buildTokenStyle(tokensCss, 'light');
    const dark = buildTokenStyle(tokensCss, 'dark');
    expect(light).toContain('<style id="pa-tokens">');
    expect(light).toContain(':root{color-scheme: light;');
    expect(light).toContain('color-scheme: light');
    expect(dark).toContain('color-scheme: dark');
    expect(light).not.toBe(dark);
  });

  it('跟随系统只按宿主给的 theme，不另看 prefers-color-scheme', () => {
    const tokens = themeTokensFor(tokensCss, 'dark');
    expect(tokens['--pa-c-canvas']).toBe(themeTokensFor(tokensCss, 'dark')['--pa-c-canvas']);
    expect(buildTokenStyle(tokensCss, 'dark')).toContain('color-scheme: dark');
  });

  it('实时改设计的覆盖跟着下发：颜色只用在改它的那一套，圆角和间距照宿主同一份换算', () => {
    const overrides = JSON.stringify({
      colors: { 'paper.light': { accent: '#123456' } },
      radius: 0,
      density: 'compact',
    });
    const plain = themeTokensFor(tokensCss, 'light', 'paper');
    const tokens = themeTokensFor(tokensCss, 'light', 'paper', overrides);
    expect(tokens['--pa-c-accent']).toBe('#123456');
    expect(tokens['--pa-radius-md']).toBe('0px');
    expect(tokens['--pa-radius-sm']).toBe('0px');
    expect(tokens['--pa-radius-pill']).toBe(plain['--pa-radius-pill']);
    expect(tokens['--pa-space-4']).toBe(scaleLength(plain['--pa-space-4'] ?? '', 0.8));
    expect(themeTokensFor(tokensCss, 'dark', 'paper', overrides)['--pa-c-accent']).toBe(
      themeTokensFor(tokensCss, 'dark', 'paper')['--pa-c-accent'],
    );
    expect(buildTokenStyle(tokensCss, 'light', 'paper', overrides)).toContain(
      '--pa-c-accent: #123456;',
    );
  });

  it('令牌之间的引用换成 --pa-*，插件面板里不留宿主的 --c-* 名字', () => {
    for (const theme of ['light', 'dark'] as const) {
      const tokens = themeTokensFor(tokensCss, theme, 'eye-care');
      expect(tokens['--pa-c-switch-off-track']).toBe('var(--pa-c-border)');
      expect(Object.values(tokens).filter((value) => value.includes('var(--c-'))).toEqual([]);
    }
  });
});

describe('宿主向插件下发主题', () => {
  function fakeIframe() {
    const messages: { message: unknown; targetOrigin: string }[] = [];
    return {
      src: 'plugin://sample-panel/client/index.mjs',
      contentWindow: { marker: 'plugin-window' },
      postMessage: (message: unknown, targetOrigin: string) =>
        messages.push({ message, targetOrigin }),
      messages,
    };
  }

  it('切主题发新消息，targetOrigin 显式且 src 不变', () => {
    const iframe = fakeIframe();
    const reporter = createThemeReporter({
      pluginId: 'sample-panel',
      tokensCss,
      send: iframe.postMessage,
    });
    reporter('light', 'paper');
    reporter('dark', 'ink');
    expect(iframe.messages).toHaveLength(2);
    expect(iframe.messages[0]?.targetOrigin).toBe('plugin://sample-panel');
    expect(iframe.messages[0]?.targetOrigin).not.toBe('*');
    expect(iframe.messages.map((item) => (item.message as { theme: Theme }).theme)).toEqual([
      'light',
      'dark',
    ]);
    expect(
      iframe.messages.map((item) => (item.message as { packageId: string }).packageId),
    ).toEqual(['paper', 'ink']);
    expect(iframe.src).toBe('plugin://sample-panel/client/index.mjs');
  });

  it('消息自带整份 style，插件不用自己拼变量', () => {
    const iframe = fakeIframe();
    const reporter = createThemeReporter({
      pluginId: 'sample-panel',
      tokensCss,
      send: iframe.postMessage,
    });
    reporter('light');
    const message = iframe.messages[0]?.message as { style: string };
    expect(message.style).toContain('<style id="pa-tokens">');
  });

  it('改了设计也只发新消息，覆盖写进 style', () => {
    const iframe = fakeIframe();
    const reporter = createThemeReporter({
      pluginId: 'sample-panel',
      tokensCss,
      send: iframe.postMessage,
    });
    reporter('light', 'eye-care', JSON.stringify({ radius: 0 }));
    const message = iframe.messages[0]?.message as { style: string };
    expect(message.style).toContain('--pa-radius-md: 0px;');
    expect(iframe.src).toBe('plugin://sample-panel/client/index.mjs');
  });
});

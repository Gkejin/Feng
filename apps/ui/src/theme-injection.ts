import { pluginBridgeOrigin, type ThemePackage } from '@feng/contracts';
import {
  overrideTokens,
  parseThemeOverrides,
  themeScope,
} from './components/settings/theme-settings';

export type InjectedTheme = 'light' | 'dark';

/** 插件面板里的令牌前缀：宿主的 --c-accent 到插件那边叫 --pa-c-accent。 */
const PANEL_PREFIX = '--pa-';

const TOKEN_PREFIXES = [
  '--c-',
  '--text-',
  '--leading-',
  '--space-',
  '--radius-',
  '--font-',
  '--measure-',
];

function blockOf(css: string, marker: RegExp): string {
  const at = css.search(marker);
  if (at < 0) {
    return '';
  }
  const open = css.indexOf('{', at);
  return css.slice(open + 1, css.indexOf('}', open));
}

function declarations(block: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    const name = match[1];
    const value = match[2];
    if (name !== undefined && value !== undefined) {
      found.set(name, value.trim());
    }
  }
  return found;
}

function picked(name: string): boolean {
  return TOKEN_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/**
 * 宿主是令牌的唯一来源：把本主题包的值挑出来换成 --pa-* 交给插件。
 * overrides 是设置里「实时改设计」的原文，和宿主页面同一份换算，插件面板跟着一起变。
 */
export function themeTokensFor(
  css: string,
  theme: InjectedTheme,
  packageId: ThemePackage = 'eye-care',
  overrides: unknown = '',
): Record<string, string> {
  const shared = declarations(blockOf(css, /^:root\s*\{/m));
  const themed = declarations(
    blockOf(
      css,
      new RegExp(`data-theme-package=['"]${packageId}['"][^{}]*data-theme=['"]${theme}['"]`),
    ),
  );
  const merged = new Map([...shared, ...themed]);
  const changed = overrideTokens(
    parseThemeOverrides(overrides),
    themeScope(packageId, theme),
    (name) => merged.get(name) ?? '',
  );
  for (const [name, value] of Object.entries(changed)) {
    if (value !== undefined) merged.set(name, value);
  }
  const result: Record<string, string> = {};
  for (const [name, value] of merged) {
    if (picked(name)) {
      // 令牌之间的引用也换成 --pa-*，插件面板里没有宿主的 --c-* 这些名字。
      result[PANEL_PREFIX + name.slice(2)] = value.replace(
        /var\(--([\w-]+)/g,
        (whole, ref: string) =>
          picked(`--${ref}`) && merged.has(`--${ref}`) ? `var(${PANEL_PREFIX}${ref}` : whole,
      );
    }
  }
  return result;
}

/** 整份令牌只挂在 :root 上：插件不用先对上 data-theme 之类的属性，收到就生效。 */
export function buildTokenStyle(
  css: string,
  theme: InjectedTheme,
  packageId: ThemePackage = 'eye-care',
  overrides: unknown = '',
): string {
  const entries = Object.entries(themeTokensFor(css, theme, packageId, overrides))
    .map(([name, value]) => `${name}: ${value};`)
    .join('');
  return `<style id="pa-tokens">:root{color-scheme: ${theme};${entries}}</style>`;
}

export interface ThemeReporterOptions {
  readonly pluginId: string;
  readonly tokensCss: string;
  readonly send: (message: unknown, targetOrigin: string) => void;
}

/** 切主题只发新消息，不重载 iframe；targetOrigin 永远显式写插件自己的 origin。 */
export function createThemeReporter(options: ThemeReporterOptions) {
  const targetOrigin = pluginBridgeOrigin(options.pluginId) ?? 'plugin://invalid';
  return (theme: InjectedTheme, packageId: ThemePackage = 'eye-care', overrides: unknown = '') => {
    options.send(
      {
        type: 'ui.theme',
        theme,
        packageId,
        style: buildTokenStyle(options.tokensCss, theme, packageId, overrides),
      },
      targetOrigin,
    );
  };
}

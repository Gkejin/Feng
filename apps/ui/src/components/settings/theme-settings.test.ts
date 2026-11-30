import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THEME_PACKAGE,
  THEME_PACKAGE_DEFINITIONS,
  THEME_PACKAGES,
  validateSettingValue,
} from '@feng/contracts';
import {
  applyThemeOverrides,
  colorsFor,
  contrastRatio,
  cssColorToHex,
  parseThemeOverrides,
  resolveAppearance,
  serializeThemeOverrides,
  themeScope,
  withColor,
} from './theme-settings';

function fakeStyle() {
  const values = new Map<string, string>();
  const style = {
    setProperty: (name: string, value: string) => {
      values.set(name, value);
    },
    removeProperty: (name: string) => {
      values.delete(name);
      return '';
    },
  };
  return { values, style };
}

describe('主题包与明暗解析', () => {
  it('缺值或坏值退回默认护眼包与 system', () => {
    expect(resolveAppearance(undefined, undefined, false)).toEqual({
      mode: 'light',
      packageId: DEFAULT_THEME_PACKAGE,
    });
    expect(resolveAppearance('sepia', 'unknown', true)).toEqual({
      mode: 'dark',
      packageId: DEFAULT_THEME_PACKAGE,
    });
  });

  it.each(THEME_PACKAGES)('%s 的 system 使用自己的浅深版本', (packageId) => {
    expect(resolveAppearance('system', packageId, false)).toEqual({ mode: 'light', packageId });
    expect(resolveAppearance('system', packageId, true)).toEqual({ mode: 'dark', packageId });
  });

  it.each(THEME_PACKAGES)('%s 的 light/dark 固定模式优先于系统', (packageId) => {
    expect(resolveAppearance('light', packageId, true)).toEqual({ mode: 'light', packageId });
    expect(resolveAppearance('dark', packageId, false)).toEqual({ mode: 'dark', packageId });
  });

  it('旧 theme 值与三套主题包都通过设置校验', () => {
    for (const theme of ['light', 'dark', 'system']) {
      expect(validateSettingValue('theme', theme).ok).toBe(true);
    }
    for (const packageId of THEME_PACKAGES) {
      expect(validateSettingValue('theme.package', packageId).ok).toBe(true);
    }
    expect(validateSettingValue('theme.package', 'unknown').ok).toBe(false);
    expect(THEME_PACKAGE_DEFINITIONS.map((item) => item.id)).toEqual([...THEME_PACKAGES]);
    expect(THEME_PACKAGE_DEFINITIONS.every((item) => item.description.length > 0)).toBe(true);
  });

  it('实时覆盖只接受合法颜色和范围，并能写回 CSS 变量；字号不在这里存', () => {
    expect(parseThemeOverrides('{坏 JSON')).toEqual({});
    // 旧版存过的 fontScale 读进来就丢掉：字号只认「阅读」里那一项。
    expect(
      parseThemeOverrides({ accent: 'red', canvas: '#123456', radius: 99, fontScale: 120 }),
    ).toEqual({
      colors: { '*': { canvas: '#123456' } },
    });
    const { values, style } = fakeStyle();
    applyThemeOverrides({ style }, { accent: '#112233', radius: 4 });
    expect(values.get('--c-accent')).toBe('#112233');
    expect(values.get('--radius-md')).toBe('4px');
    expect(values.has('--text-root')).toBe(false);
    applyThemeOverrides({ style }, '');
    expect(values.size).toBe(0);
  });

  it('颜色按主题包和明暗分开存：浅色里改的不带进深色，旧格式的颜色对每套都生效', () => {
    const light = themeScope('eye-care', 'light');
    const dark = themeScope('eye-care', 'dark');
    const edited = withColor({}, light, 'canvas', '#ffffff');
    expect(parseThemeOverrides(serializeThemeOverrides(edited))).toEqual({
      colors: { 'eye-care.light': { canvas: '#ffffff' } },
    });
    expect(colorsFor(edited, dark)).toEqual({});
    expect(
      colorsFor(
        {
          colors: {
            '*': { accent: '#111111', canvas: '#222222' },
            'ink.dark': { accent: '#333333' },
          },
        },
        'ink.dark',
      ),
    ).toEqual({ accent: '#333333', canvas: '#222222' });
    expect(
      parseThemeOverrides({
        colors: { 'nope.light': { accent: '#111111' }, 'paper.dark': { accent: 'blue' } },
      }),
    ).toEqual({});
    expect(serializeThemeOverrides({})).toBe('');

    const { values, style } = fakeStyle();
    applyThemeOverrides({ style }, serializeThemeOverrides(edited), { scope: light });
    expect(values.get('--c-canvas')).toBe('#ffffff');
    applyThemeOverrides({ style }, serializeThemeOverrides(edited), { scope: dark });
    expect(values.has('--c-canvas')).toBe(false);
  });

  it('间距疏密按当前主题包自己的取值缩放，标准不写覆盖', () => {
    const { values, style } = fakeStyle();
    const base: Record<string, string> = { '--space-2': '0.5rem', '--space-4': '1rem' };
    const readToken = (name: string) => base[name] ?? '';
    applyThemeOverrides({ style }, { density: 'compact' }, { readToken });
    expect(values.get('--space-2')).toBe('0.4rem');
    expect(values.get('--space-4')).toBe('0.8rem');
    applyThemeOverrides({ style }, { density: 'comfortable' }, { readToken });
    expect(values.get('--space-4')).toBe('1.2rem');
    applyThemeOverrides({ style }, {}, { readToken });
    expect(values.has('--space-4')).toBe(false);
    expect(parseThemeOverrides({ density: 'huge' })).toEqual({});
  });

  it('圆角以 --radius-md 为准，其余几档照主题包自己的比例一起变，药丸形不动', () => {
    const { values, style } = fakeStyle();
    const base: Record<string, string> = {
      '--radius-xs': '8px',
      '--radius-sm': '8px',
      '--radius-md': '10px',
      '--radius-lg': '12px',
      '--radius-pill': '999px',
    };
    const readToken = (name: string) => base[name] ?? '';
    applyThemeOverrides({ style }, { radius: 20 }, { readToken });
    expect(values.get('--radius-md')).toBe('20px');
    expect(values.get('--radius-sm')).toBe('16px');
    expect(values.get('--radius-xs')).toBe('16px');
    expect(values.get('--radius-lg')).toBe('24px');
    expect(values.has('--radius-pill')).toBe(false);
    applyThemeOverrides({ style }, { radius: 0 }, { readToken });
    expect(values.get('--radius-sm')).toBe('0px');
    applyThemeOverrides({ style }, {}, { readToken });
    expect(values.has('--radius-sm')).toBe(false);
  });
});

describe('取色框显示的令牌颜色', () => {
  it('六位、三位、rgb 和 rgba 都换成六位十六进制，认不出给空串', () => {
    expect(cssColorToHex(' #B4432C ')).toBe('#b4432c');
    expect(cssColorToHex('#abc')).toBe('#aabbcc');
    expect(cssColorToHex('rgb(30, 29, 26)')).toBe('#1e1d1a');
    expect(cssColorToHex('rgba(244 242 236 / 0.5)')).toBe('#f4f2ec');
    expect(cssColorToHex('rgb(300, 0, 0)')).toBe('');
    expect(cssColorToHex('var(--c-accent)')).toBe('');
    expect(cssColorToHex('')).toBe('');
  });

  it('对比度照 WCAG 2 算：黑白 21:1，#767676 配白刚过 4.5:1', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5);
    expect(contrastRatio('#767676', '#ffffff')).toBeGreaterThan(4.5);
    expect(contrastRatio('#777777', '#ffffff')).toBeLessThan(4.5);
    expect(contrastRatio('red', '#ffffff')).toBeNull();
  });
});

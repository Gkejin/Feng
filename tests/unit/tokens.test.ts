import { describe, expect, it } from 'vitest';
import { THEME_MODES, THEME_PACKAGES } from '../../packages/contracts/src/settings';
import { readThemeCss } from './helpers/theme-css';

const css = readThemeCss();

/** 取某个选择器后面那一对花括号里的内容；令牌块里没有嵌套规则。 */
function blockOf(selector: string): string {
  const start = css.indexOf(selector);
  expect(start, `找不到选择器 ${selector}`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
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

const VARIANTS = THEME_PACKAGES.flatMap((packageId) =>
  (['light', 'dark'] as const).map((mode) => ({
    packageId,
    mode,
    selector:
      packageId === 'eye-care'
        ? `:root[data-theme='${mode}']`
        : `:root[data-theme-package='${packageId}'][data-theme='${mode}']`,
    tokens: declarations(
      blockOf(
        packageId === 'eye-care'
          ? `:root[data-theme='${mode}']`
          : `:root[data-theme-package='${packageId}'][data-theme='${mode}']`,
      ),
    ),
  })),
);

const shared = declarations(blockOf(':root {'));
const all = new Map([...shared, ...VARIANTS.flatMap((variant) => [...variant.tokens])]);

const COLOR_TOKENS = [
  '--c-canvas',
  '--c-surface',
  '--c-surface-raised',
  '--c-preview-paper',
  '--c-surface-secondary',
  '--c-surface-sunken',
  '--c-code-bg',
  '--c-surface-hover',
  '--c-surface-selected',
  '--c-line-subtle',
  '--c-line',
  '--c-border',
  '--c-fg',
  '--c-fg-muted',
  '--c-fg-subtle',
  '--c-fg-disabled',
  '--c-fg-on-solid',
  '--c-accent',
  '--c-accent-hover',
  '--c-accent-fg',
  '--c-accent-soft',
  '--c-danger',
  '--c-danger-hover',
  '--c-danger-fg',
  '--c-danger-soft',
  '--c-success',
  '--c-success-fg',
  '--c-success-soft',
  '--c-warning',
  '--c-warning-fg',
  '--c-warning-soft',
  '--c-info',
  '--c-info-soft',
  '--c-switch-off-track',
  '--c-focus-ring',
  '--c-overlay',
  '--c-overlay-drawer',
  '--shadow-sm',
  '--shadow-md',
  '--shadow-lg',
  '--shadow-overlay',
  ...Array.from({ length: 8 }, (_, index) => `--c-member-${index + 1}`),
];

const TEXT_ROLES = ['caption', 'label', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl'] as const;
const SPACE_ROLES = ['1', '2', '3', '4', '6', '8', '10', '12'] as const;
const RADIUS_ROLES = ['xs', 'sm', 'md', 'lg', 'pill'] as const;
const WEIGHT_ROLES = ['normal', 'medium', 'semibold'] as const;

function variant(packageId: (typeof THEME_PACKAGES)[number], mode: 'light' | 'dark') {
  const found = VARIANTS.find((item) => item.packageId === packageId && item.mode === mode);
  if (found === undefined) throw new Error(`缺少主题变体 ${packageId}/${mode}`);
  return found.tokens;
}

describe('三套主题包设计令牌', () => {
  it('契约里的每个主题包都有完整浅深变体', () => {
    expect(VARIANTS).toHaveLength(THEME_PACKAGES.length * 2);
    for (const packageId of THEME_PACKAGES) {
      expect(variant(packageId, 'light').size).toBeGreaterThan(80);
      expect(variant(packageId, 'dark').size).toBeGreaterThan(80);
    }
    expect(THEME_MODES).toEqual(['light', 'dark', 'system']);
  });

  it('六个变体的令牌名集合完全一致', () => {
    const expected = new Set(VARIANTS[0]!.tokens.keys());
    for (const item of VARIANTS) {
      expect([...item.tokens.keys()].sort(), `${item.packageId}/${item.mode} 令牌名`).toEqual(
        [...expected].sort(),
      );
    }
  });

  it.each(VARIANTS)('$packageId/$mode 的颜色与层次令牌都有值', (item) => {
    for (const name of COLOR_TOKENS) {
      expect(item.tokens.get(name), `${item.packageId}/${item.mode} 缺 ${name}`).toBeTruthy();
    }
  });

  it('文件里每个 var(--x) 引用都有定义', () => {
    for (const match of css.matchAll(/var\((--[\w-]+)/g)) {
      const name = match[1] ?? '';
      expect(name).not.toBe('');
      expect(all.has(name), `${name} 被引用但没有定义`).toBe(true);
    }
  });

  it.each(VARIANTS)('$packageId/$mode 的字号走 rem、行高是无单位倍数', (item) => {
    for (const role of TEXT_ROLES) {
      expect(item.tokens.get(`--text-${role}`)).toMatch(/^\d+(\.\d+)?rem$/);
      expect(item.tokens.get(`--leading-${role}`)).toMatch(/^\d+(\.\d+)?$/);
    }
  });

  it.each(VARIANTS)('$packageId/$mode 的间距走 rem 与 4px 网格', (item) => {
    for (const role of SPACE_ROLES) {
      const value = item.tokens.get(`--space-${role}`) ?? '';
      expect(value).toMatch(/^\d+(\.\d+)?rem$/);
      expect(Number.parseFloat(value) % 0.25, `${role} 不在 4px 网格上`).toBe(0);
    }
  });

  it.each(VARIANTS)('$packageId/$mode 的圆角独立设定且封顶 16px', (item) => {
    for (const role of RADIUS_ROLES) {
      const value = item.tokens.get(`--radius-${role}`) ?? '';
      expect(value).toMatch(/^\d+px$/);
      if (role !== 'pill') expect(Number.parseFloat(value)).toBeLessThanOrEqual(16);
    }
    expect(item.tokens.get('--radius-pill')).toBe('999px');
  });

  it('三套包各自拥有不同的颜色、字号、间距、圆角组合', () => {
    const categories = [
      COLOR_TOKENS,
      TEXT_ROLES.flatMap((role) => [`--text-${role}`, `--leading-${role}`]),
      SPACE_ROLES.map((role) => `--space-${role}`),
      RADIUS_ROLES.map((role) => `--radius-${role}`),
    ];
    for (const names of categories) {
      const signatures = THEME_PACKAGES.map((packageId) =>
        JSON.stringify(names.map((name) => variant(packageId, 'light').get(name))),
      );
      expect(new Set(signatures).size, names.join('、')).toBe(THEME_PACKAGES.length);
    }
  });

  it('每套包的浅深版本有自己的颜色，而不是同一个色板反相', () => {
    for (const packageId of THEME_PACKAGES) {
      expect(variant(packageId, 'light').get('--c-canvas')).not.toBe(
        variant(packageId, 'dark').get('--c-canvas'),
      );
      expect(variant(packageId, 'light').get('--c-fg')).not.toBe(
        variant(packageId, 'dark').get('--c-fg'),
      );
    }
  });

  it('默认护眼包保留原草稿的密度与圆角', () => {
    for (const mode of ['light', 'dark'] as const) {
      const tokens = variant('eye-care', mode);
      expect(tokens.get('--text-base')).toBe('0.9375rem');
      expect(tokens.get('--space-4')).toBe('1rem');
      expect(tokens.get('--radius-xs')).toBe('8px');
      expect(tokens.get('--radius-sm')).toBe('8px');
      expect(tokens.get('--radius-md')).toBe('10px');
      expect(tokens.get('--radius-lg')).toBe('12px');
    }
  });

  it('字重三档、焦点环宽与偏移、根字号旋钮仍有统一约束', () => {
    for (const item of VARIANTS) {
      for (const role of WEIGHT_ROLES) {
        expect(item.tokens.get(`--font-weight-${role}`)).toBe(
          { normal: '400', medium: '500', semibold: '600' }[role],
        );
      }
      expect(item.tokens.get('--c-focus-ring')).toBeTruthy();
    }
    expect(all.get('--focus-ring-width')).toBe('2px');
    expect(all.get('--focus-ring-offset')).toBe('2px');
    expect(all.get('--text-root')).toBe('100%');
  });

  it('字体栈与阅读行宽上限仍在令牌里', () => {
    expect(all.get('--font-sans')).toContain('Microsoft YaHei UI');
    expect(all.get('--font-mono')).toContain('Cascadia Mono');
    expect(all.get('--measure-text')).toBe('480px');
  });

  it('不引 Tailwind：纯 CSS 变量，没有 @theme 与 tailwindcss 导入', () => {
    expect(css).not.toContain('@theme');
    expect(css).not.toContain('tailwindcss');
  });
});

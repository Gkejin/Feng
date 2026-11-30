import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { THEME_PACKAGES } from '../../packages/contracts/src/settings';
import { checkTheme, contrastRatio, themeFile } from '../../scripts/contrast.mjs';

const VARIANTS = THEME_PACKAGES.flatMap((packageId) =>
  (['light', 'dark'] as const).map((mode) => ({
    id: `${packageId}-${mode}`,
    mode,
    css: readFileSync(themeFile(packageId), 'utf8'),
  })),
);

/** 三套主题的浅色和深色都按 WCAG 2.2：文字 4.5:1、控件边框与图形 3:1。 */
describe('主题包令牌对比度', () => {
  it('公式对得上 WCAG 的两个端点', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1, 5);
  });

  it.each(VARIANTS)('$id 配对表里的每一对都达标', ({ css, mode }) => {
    const { rows, failures } = checkTheme(css, mode);
    expect(rows.length).toBeGreaterThan(100);
    expect(failures.map((row) => `${row.fg} 在 ${row.bg} 上 ${row.ratio.toFixed(2)}`)).toEqual([]);
  });
});

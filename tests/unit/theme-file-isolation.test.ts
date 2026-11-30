import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { themeTokensFor } from '../../apps/ui/src/theme-injection';

const stylesDir = fileURLToPath(new URL('../../apps/ui/src/styles/', import.meta.url));
const themeFiles = [
  { packageId: 'eye-care', fileName: 'eye-care.css' },
  { packageId: 'paper', fileName: 'paper.css' },
  { packageId: 'ink', fileName: 'ink.css' },
] as const;

function readStyle(fileName: string): string {
  return readFileSync(stylesDir + fileName, 'utf8');
}

function blocks(css: string) {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^@import[^;]+;\s*/gm, '');
  return [...withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selectors: match[1]!.split(',').map((selector) => selector.trim().replace(/\s+/g, ' ')),
    declarations: [...match[2]!.matchAll(/(--[\w-]+)\s*:/g)].map((item) => item[1]!).sort(),
  }));
}

describe('主题文件隔离', () => {
  it('tokens.css 只留共用基线，并按护眼、纸面、墨黑顺序引入', () => {
    const css = readStyle('tokens.css');
    expect(css.match(/^@import .+;$/gm)).toEqual([
      "@import './themes/eye-care.css';",
      "@import './themes/paper.css';",
      "@import './themes/ink.css';",
    ]);
    expect(css).not.toContain('data-theme-package');
    expect(blocks(css)).toHaveLength(1);
    expect(blocks(css)[0]?.selectors).toEqual([':root']);
  });

  it.each(themeFiles)('$packageId 文件只含自己的浅深两个变体', ({ packageId, fileName }) => {
    const css = readStyle('themes/' + fileName);
    const themedBlocks = blocks(css);
    expect(themedBlocks).toHaveLength(2);

    for (const mode of ['light', 'dark'] as const) {
      const block = themedBlocks.find((item) =>
        item.selectors.some((selector) => selector.includes("data-theme='" + mode + "'")),
      );
      expect(block, packageId + '/' + mode + ' 缺少变体').toBeDefined();
      expect(block!.selectors.join(' ')).toContain("data-theme='" + mode + "'");
      if (packageId === 'eye-care') {
        const expected =
          mode === 'light'
            ? [
                ':root',
                ":root[data-theme='light']",
                ":root[data-theme-package='eye-care'][data-theme='light']",
              ]
            : [
                ":root[data-theme='dark']",
                ":root[data-theme-package='eye-care'][data-theme='dark']",
              ];
        expect(block!.selectors).toEqual(expected);
      } else {
        expect(block!.selectors).toEqual([
          ":root[data-theme-package='" + packageId + "'][data-theme='" + mode + "']",
        ]);
      }
    }

    for (const other of themeFiles) {
      if (other.packageId !== packageId) {
        expect(css).not.toContain("data-theme-package='" + other.packageId + "'");
      }
    }
    expect(themedBlocks[0]?.declarations).toEqual(themedBlocks[1]?.declarations);
  });

  it('运行时合并拆分布局文件后仍能提取六套完整令牌', () => {
    const css = [
      readStyle('tokens.css'),
      ...themeFiles.map(({ fileName }) => readStyle('themes/' + fileName)),
    ].join('\n');
    for (const { packageId } of themeFiles) {
      for (const mode of ['light', 'dark'] as const) {
        const tokens = themeTokensFor(css, mode, packageId);
        expect(tokens['--pa-c-canvas'], packageId + '/' + mode).toBeTruthy();
        expect(Object.keys(tokens).length).toBeGreaterThan(80);
      }
    }
  });

  it('三份主题文件没有同名选择器，包专属规则不会互相覆盖', () => {
    const selectorOwners = new Map<string, string[]>();
    for (const { packageId, fileName } of themeFiles) {
      for (const block of blocks(readStyle('themes/' + fileName))) {
        for (const selector of block.selectors) {
          selectorOwners.set(selector, [...(selectorOwners.get(selector) ?? []), packageId]);
        }
      }
    }
    for (const [selector, owners] of selectorOwners) {
      expect(owners, '选择器 ' + selector + ' 被多份主题文件声明').toHaveLength(1);
    }

    const css = readStyle('tokens.css');
    const imports = [...css.matchAll(/^@import '\.\/themes\/([^']+)\.css';$/gm)].map(
      (match) => match[1],
    );
    expect(imports).toEqual(['eye-care', 'paper', 'ink']);
  });
});

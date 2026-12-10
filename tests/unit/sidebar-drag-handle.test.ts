import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// t1989：左栏插件组悬停出的拖拽把手放在行右端的留白处，悬停前后原有图标和文字不动。
const css = readFileSync(
  new URL('../../apps/ui/src/styles/workspace.css', import.meta.url),
  'utf8',
);

function block(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('左栏插件组的拖拽把手', () => {
  it('把手贴在行右端 8，不在左边', () => {
    const handle = block('.side-foot-handle');
    expect(handle).toMatch(/right: var\(--space-2\)/);
    expect(handle).not.toMatch(/\bleft: 0/);
    expect(handle).toContain('position: absolute');
  });

  it('把手只换透明度，不占位、不推挤原有内容', () => {
    const shown = block(
      '.side-foot-reorder > li:hover > .side-foot-handle,\n.side-foot-reorder > li:focus-within > .side-foot-handle',
    );
    expect(shown.slice(shown.indexOf('{') + 1)).toMatch(/^\s*opacity: 1;\s*$/);
  });

  it('行右边常驻给把手留出位置：行尾件数点不会和把手叠上', () => {
    const item = block('.side-foot-reorder .side-foot-item');
    expect(item).toContain('padding-right: var(--space-8)');
  });
});

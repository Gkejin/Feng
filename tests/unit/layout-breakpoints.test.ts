// 窄窗口走查 t1687 的前端修复（t1747）：浮层不盖状态栏、撤回中心窄档、设置页窄档和目录断点、截断补悬停全文。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MEDIUM_MIN, truncatedTitle, WIDE_MIN } from '../../apps/ui/src/layout';

function css(path: string): string {
  return readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
}

/** 取 header 开头那条规则的花括号里的内容（header 可以带也可以不带「{」，里面嵌套的括号会跳过）；找不到回空串。 */
function blockAfter(text: string, header: string): string {
  const start = text.indexOf(header);
  if (start < 0) return '';
  const open = text.indexOf('{', start);
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1;
    if (text[index] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, index);
    }
  }
  return '';
}

describe('三档断点不动', () => {
  it('1024 和 1280 两条线有规格单测锁着（tests/unit/layout.test.ts），这次不挪', () => {
    expect(MEDIUM_MIN).toBe(1024);
    expect(WIDE_MIN).toBe(1280);
  });
});

describe('窄档、中档的浮层不盖状态栏', () => {
  const layout = css('apps/ui/src/styles/layout.css');

  it('窄档左右栏浮层和中档右栏抽屉从顶栏下沿到状态栏上沿', () => {
    for (const header of [
      ".app[data-layout='narrow'] .col-right {",
      ".app[data-layout='medium'] .col-right {",
    ]) {
      const rule = blockAfter(layout, header);
      expect(rule, header).toContain('top: var(--titlebar-height);');
      expect(rule, header).toContain('bottom: var(--statusbar-height);');
    }
  });

  it('两档的遮罩也停在状态栏上沿，状态栏不被压暗、点得到', () => {
    for (const header of [
      ".app[data-layout='medium'][data-drawer='open'] .drawer-overlay {",
      ".app[data-layout='narrow'][data-tab='right'] .drawer-overlay {",
    ]) {
      expect(blockAfter(layout, header), header).toContain(
        'inset: var(--titlebar-height) 0 var(--statusbar-height);',
      );
    }
  });
});

describe('撤回中心窄档', () => {
  const undo = css('plugins/undo-center/client/ui/undo-center.css');

  it('按自己的宽度排：不到 760 时每条的按钮换到正文下方，筛选栏一项一行', () => {
    expect(blockAfter(undo, '.undo-center {')).toContain('container-type: inline-size;');
    const narrow = blockAfter(undo, '@container (max-width: 760px)');
    expect(blockAfter(narrow, '.undo-list li {')).toContain('flex-direction: column;');
    expect(blockAfter(narrow, '.undo-filters {')).toContain('flex-direction: column;');
  });
});

describe('设置页窄档和左侧目录的断点跟主界面三档对齐', () => {
  const settings = css('apps/ui/src/components/settings/settings-page.css');

  it('左侧目录在中档那条线（1024）出来，窄档左右内边距收到 12', () => {
    expect(blockAfter(settings, `@media (min-width: ${MEDIUM_MIN}px)`)).toContain('.settings-nav');
    const narrow = blockAfter(settings, `@media (max-width: ${MEDIUM_MIN - 1}px)`);
    expect(blockAfter(narrow, '.settings-inner {')).toContain('padding: 0 var(--space-3);');
  });
});

describe('截断的文字补悬停全文', () => {
  const box = { scrollWidth: 120, clientWidth: 120, scrollHeight: 20, clientHeight: 20 };

  it('一行省略号或溢出被藏起时给全文，空白压成一个', () => {
    expect(truncatedTitle({ ...box, scrollWidth: 180, textContent: '帮手小组 · 写代码' })).toBe(
      '帮手小组 · 写代码',
    );
    expect(truncatedTitle({ ...box, scrollHeight: 44, textContent: ' 风\n  · 管家 ' })).toBe(
      '风 · 管家',
    );
  });

  it('没截断、差 1 像素以内（小数取整）、没有字都不给', () => {
    expect(truncatedTitle({ ...box, textContent: '风' })).toBeNull();
    expect(truncatedTitle({ ...box, scrollWidth: 121, textContent: '风' })).toBeNull();
    expect(truncatedTitle({ ...box, scrollWidth: 200, textContent: '   ' })).toBeNull();
    expect(truncatedTitle({ ...box, scrollWidth: 200, textContent: null })).toBeNull();
  });
});

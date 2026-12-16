import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  defaultMaxWidth,
  measureText,
  readingMeasure,
} from '../../apps/ui/src/components/reading/measure';

// t1990：对话流在主区里居中限宽，表格和代码可以放宽，输入框同宽同中线。
const css = readFileSync(
  new URL('../../apps/ui/src/components/inbox/activity.css', import.meta.url),
  'utf8',
);

function block(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('对话流居中限宽', () => {
  it('整行宽 = 名字槽 80 + 正文宽 + 半个正文宽：成员贴左，你的话靠右', () => {
    expect(block('.col-center .flow > *')).toContain(
      'max-width: calc(var(--reading-measure) * 1.5 + 80px)',
    );
  });

  it('消息流里每块限宽并水平居中', () => {
    const rule = block('.col-center .flow > *');
    expect(rule).toContain('margin-inline: auto');
  });

  it('输入框和整行共用左右边：和整行同宽的轨道，框子让出名字槽、伸到整行右边', () => {
    const rule = block('.col-center .composer');
    expect(rule).toContain(
      'grid-template-columns: minmax(0, calc(var(--reading-measure) * 1.5 + 80px))',
    );
    expect(rule).toContain('justify-content: center');
    // 两边和消息流一样留出滚动条位，出不出滚动条都对得上
    expect(rule).toContain('scrollbar-gutter: stable both-edges');
    expect(block('.col-center .flow')).toContain('scrollbar-gutter: stable both-edges');
    const inner = block('.col-center .composer > *');
    expect(inner).not.toContain('max-width');
    expect(inner).toContain('margin-left: var(--entry-fold-indent)');
  });

  it('整行和输入框按同一档字号算行宽，字号不随窗口宽度跳档', () => {
    expect(block('.col-center .flow > *')).toContain('font-size: var(--text-flow)');
    expect(block('.col-center .composer')).toContain('font-size: var(--text-flow)');
    expect(css).not.toMatch(/--text-flow\s*:/u);
  });

  it('表格和代码块以正文为中心对称放宽，不伸出主区', () => {
    const rule = block('.col-center .flow .entry-text:not(.is-folded) .md :is(table, pre)');
    expect(rule).toContain('left: 50%');
    expect(rule).toContain('translate: -50% 0');
    expect(rule).toContain('max-width: min(1100px, 100cqw - 80px)');
    expect(block('.col-center .flow')).toContain('container-type: inline-size');
  });

  it('成员的回答正文铺满整行正文那一栏，和执行条、输入框同一列（走查第 70 条）', () => {
    expect(block('.col-center .flow .entry:not(.is-user) .entry-text')).toContain(
      'max-width: 100%',
    );
  });

  // 放宽的上限：正文铺满整行减名字槽，正文中心到消息流两边的距离取近的一边的两倍，不小于 CSS 里给的上限，就不会伸出主区。
  it.each([
    [600, 480],
    [600, 720],
    [1100, 816],
    [1300, 480],
    [1300, 720],
    [1600, 816],
  ])('消息流宽 %i、阅读宽度 %i 时以正文为中心对称最宽不小于 CSS 上限', (flow, measure) => {
    const row = Math.min(flow, measure * 1.5 + 80);
    const body = row - 80;
    const start = (flow - row) / 2;
    const center = start + 80 + body / 2;
    const cap = flow - 80;
    expect(2 * Math.min(center, flow - center)).toBeGreaterThanOrEqual(cap - 0.001);
  });
});

// 行宽默认 600（阅读宽度约 40 字、对话正文约 60 字），去掉写死的 40em 上限，只认设置里的值；设置页滑杆旁的数按对话正文换算字数。
describe('行宽只认设置里的值', () => {
  const read = (file: string): string =>
    readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

  it('默认 600：阅读宽度 40em，对话正文约 60 字', () => {
    expect(defaultMaxWidth()).toBe(600);
    expect(measureText(undefined)).toBe('对话每行约 60 字');
    expect(readingMeasure(undefined)).toBe('40em');
    expect(read('apps/ui/src/styles/tokens.css')).toContain('--reading-measure: calc(600em / 15);');
  });

  it('滑杆拖到别的数，旁边的字数跟着变', () => {
    expect(measureText(480)).toBe('对话每行约 48 字');
    expect(measureText(750)).toBe('对话每行约 75 字');
    expect(readingMeasure(600)).toBe('40em');
  });

  it('正文、消息列、输入框、提示条都不再写死 40em', () => {
    for (const file of [
      'apps/ui/src/components/reading/reading.css',
      'apps/ui/src/components/inbox/activity.css',
      'apps/ui/src/styles/workspace.css',
    ]) {
      expect(read(file), file).not.toMatch(/40em/u);
    }
  });

  it('提示条和正文、输入框共用左右边：栈按输入框框子量位置，每条撑满这一栏', () => {
    const workspace = read('apps/ui/src/styles/workspace.css');
    const start = workspace.indexOf(".notice-stack[data-anchor='composer'] > .app-notice {");
    expect(start).toBeGreaterThanOrEqual(0);
    const rule = workspace.slice(start, workspace.indexOf('}', start));
    expect(rule).toContain('width: 100%');
    expect(rule).toContain('max-width: 100%');
    expect(read('apps/ui/src/components/status/NoticeStack.tsx')).toContain(
      "rectOf(document.querySelector('.col-center .composer-box'))",
    );
  });
});

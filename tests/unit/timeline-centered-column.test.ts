import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  defaultMaxWidth,
  measureHint,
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
  it('整行宽 = 正文宽 + 两边各 80：名字栏挂在正文左边，正文中线就是中栏中线', () => {
    expect(block('.col-center .flow > *')).toContain(
      'max-width: calc(var(--reading-measure) + 160px)',
    );
  });

  it('消息流里每块限宽并水平居中', () => {
    const rule = block('.col-center .flow > *');
    expect(rule).toContain('margin-inline: auto');
  });

  it('输入框和正文同宽同中线：去掉左边对着名字栏的那一格', () => {
    const rule = block('.col-center .composer');
    expect(rule).toContain('max-width: calc(var(--reading-measure) + 2 * var(--space-8))');
    expect(rule).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(rule).toContain('margin-inline: auto');
    expect(block('.col-center .composer > *')).toContain('grid-column: 1');
  });

  it('表格和代码块以正文为中心对称放宽，不伸出主区', () => {
    const rule = block('.col-center .flow .entry-text:not(.is-folded) .md :is(table, pre)');
    expect(rule).toContain('left: 50%');
    expect(rule).toContain('translate: -50% 0');
    expect(rule).toContain('max-width: min(1100px, 100cqw - 80px)');
    expect(block('.col-center .flow')).toContain('container-type: inline-size');
  });

  // 放宽的上限为什么是 100cqw - 80：正文中心到消息流两边的距离取近的一边的两倍，和正文多宽无关。
  it.each([
    [600, 480],
    [600, 720],
    [1300, 480],
    [1300, 720],
  ])('消息流宽 %i、正文 %i 时以正文为中心对称最宽不小于 消息流宽 - 80', (flow, measure) => {
    const row = Math.min(flow, measure + 160);
    const body = Math.min(measure, row - 80);
    const start = (flow - row) / 2;
    const center = start + 80 + body / 2;
    expect(2 * Math.min(center, flow - center)).toBeGreaterThanOrEqual(flow - 80);
  });
});

// 行宽默认 680（每行最多约 45 字），去掉写死的 40em 上限，只认设置里的值；设置页说明跟着滑杆换算字数。
describe('行宽只认设置里的值', () => {
  const read = (file: string): string =>
    readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

  it('默认 680，约 45 字', () => {
    expect(defaultMaxWidth()).toBe(680);
    expect(measureHint(undefined)).toBe('每行最多约 45 字，窗口窄时自动收窄');
    expect(readingMeasure(undefined)).toBe(`${680 / 15}em`);
    expect(read('apps/ui/src/styles/tokens.css')).toContain('--reading-measure: calc(680em / 15);');
  });

  it('滑杆拖到别的数，说明里的字数跟着变', () => {
    expect(measureHint(480)).toBe('每行最多约 32 字，窗口窄时自动收窄');
    expect(measureHint(800)).toBe('每行最多约 53 字，窗口窄时自动收窄');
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

  it('提示条最宽和正文一样', () => {
    expect(read('apps/ui/src/styles/workspace.css')).toContain(
      'max-width: min(var(--reading-measure), calc(100% - 32px));',
    );
  });
});

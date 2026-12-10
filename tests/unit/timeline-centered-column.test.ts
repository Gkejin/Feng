import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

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
  it('整列宽跟阅读设置里的正文宽度走（和正文同一个算法）加名字槽 80', () => {
    expect(block('.col-center .flow > *')).toContain(
      'max-width: calc(min(var(--reading-measure), 40em) + 80px)',
    );
  });

  it('消息流里每块限宽并水平居中', () => {
    const rule = block('.col-center .flow > *');
    expect(rule).toContain('margin-inline: auto');
  });

  it('输入框和消息流同宽同中线', () => {
    const rule = block('.col-center .composer');
    expect(rule).toContain(
      'max-width: calc(min(var(--reading-measure), 40em) + 80px + 2 * var(--space-8))',
    );
    expect(rule).toContain('margin-inline: auto');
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
  ])('消息流宽 %i、正文 %i 时对称最宽是 消息流宽 - 80', (flow, measure) => {
    const body = Math.min(measure, flow - 80);
    const start = Math.max(0, (flow - 80 - measure) / 2);
    const center = start + 80 + body / 2;
    expect(2 * Math.min(center, flow - center)).toBe(flow - 80);
  });
});

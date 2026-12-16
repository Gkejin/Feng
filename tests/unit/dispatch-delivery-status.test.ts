import { describe, expect, it } from 'vitest';
import { collectDelivery, statusSummaryOf } from '../../plugins/dispatch/delivery.mjs';

/** 一次什么都不改的交付收集：只看交回摘要怎么抽。 */
async function deliver(reply: string) {
  return await collectDelivery({
    changedFiles: [],
    addedFiles: [],
    root: 'D:/副本/t1',
    base: '',
    git: () => Promise.resolve(''),
    size: () => Promise.resolve(0),
    readText: () => Promise.resolve(''),
    reply,
  });
}

describe('交回摘要从成员最后一条回复抽', () => {
  it('有状态行：取状态行和它后面的行，前面的铺垫不算', () => {
    const summary = statusSummaryOf(
      [
        '看了一圈，先改了交付收集。',
        '状态：做完',
        '提交号：abc1234',
        '验收：两个单测文件全过',
      ].join('\n'),
    );
    expect(summary).toBe('状态：做完\n提交号：abc1234\n验收：两个单测文件全过');
  });

  it('状态行前面带列表、引用、加粗记号也认，摘要里留着干净的那行', () => {
    expect(statusSummaryOf('- **状态：做完**\n改了：plugins/dispatch/delivery.mjs')).toBe(
      '状态：做完\n改了：plugins/dispatch/delivery.mjs',
    );
    expect(statusSummaryOf('> 状态：没做完：等浏览器开\n卡在：Chrome 没开')).toBe(
      '状态：没做完：等浏览器开\n卡在：Chrome 没开',
    );
    expect(statusSummaryOf('1. 先跑单测\n2. 状态：做完\n提交号：abc1234')).toBe(
      '状态：做完\n提交号：abc1234',
    );
  });

  it('半角冒号也认', () => {
    expect(statusSummaryOf('状态: 做完\n提交号：abc1234')).toBe('状态: 做完\n提交号：abc1234');
  });

  it('状态行后面最多取 20 行', () => {
    const tail = Array.from({ length: 30 }, (_, index) => `第 ${index + 1} 行`);
    const lines = statusSummaryOf(['状态：做完', ...tail].join('\n')).split('\n');
    expect(lines).toHaveLength(21);
    expect(lines[0]).toBe('状态：做完');
    expect(lines[20]).toBe('第 20 行');
  });

  it('没有状态行：取最后一段正文', () => {
    expect(
      statusSummaryOf(['第一段：先看代码。', '', '第二段：改完了，单测过了。', ''].join('\n')),
    ).toBe('第二段：改完了，单测过了。');
  });

  it('没有状态行时最后一段超过 500 字截断', () => {
    const long = '字'.repeat(600);
    expect(statusSummaryOf(`开头一句\n\n${long}`)).toBe('字'.repeat(500));
  });

  it('什么都没回：摘要为空', () => {
    expect(statusSummaryOf('')).toBe('');
    expect(statusSummaryOf(undefined)).toBe('');
  });

  it('交回时把摘要带上：collectDelivery 的 summary 就是抽出来的那段', async () => {
    const result = await deliver('状态：做完\n提交号：abc1234\n验收：两个单测文件全过');
    expect(result.summary).toBe('状态：做完\n提交号：abc1234\n验收：两个单测文件全过');
    expect(result.changedFiles).toEqual([]);
  });

  it('成员没写状态行：交回摘要退成最后一段正文', async () => {
    const result = await deliver('改好了，单测也过了。');
    expect(result.summary).toBe('改好了，单测也过了。');
  });

  it('两段状态取后一段：先写没做完又写做完，以最后一段为准', () => {
    expect(
      statusSummaryOf(
        ['状态：没做完：等锁', '提交号：old', '', '重写交回。', '状态：做完', '提交号：new'].join(
          '\n',
        ),
      ),
    ).toBe('状态：做完\n提交号：new');
  });

  it('行首没有「状态：」时认句中的做完和没做完：原因', () => {
    expect(
      statusSummaryOf(
        [
          'I checked the repo and ran the tests first.',
          'Status: 做完.状态：做完',
          '',
          '提交号：abc1234',
        ].join('\n'),
      ),
    ).toBe('状态：做完\n\n提交号：abc1234');
    expect(statusSummaryOf('改到一半。状态：没做完：钩子还没过\n提交号：def')).toBe(
      '状态：没做完：钩子还没过\n提交号：def',
    );
  });

  it('代码块里的「状态：」不算，取代码块外的最后一段', () => {
    expect(
      statusSummaryOf(
        [
          '看了一圈。',
          '```text',
          '状态：没做完：示例代码',
          '```',
          '状态：做完',
          '提交号：abc1234',
        ].join('\n'),
      ),
    ).toBe('状态：做完\n提交号：abc1234');
  });

  it('摘要超长时裁中间并注明省了多少字', () => {
    const text = '状态：做完\n' + '字'.repeat(3000);
    expect(statusSummaryOf(text)).toBe(
      text.slice(0, 900) + '\n（中间省略 ' + (text.length - 1800) + ' 字）\n' + text.slice(-900),
    );
  });
});

describe('交回摘要不把「」里引的状态当这一轮的状态', () => {
  it('复述交回格式时不从引号里截，退回最后一段正文', () => {
    const reply = '收到：交回第一行写「状态：做完」或「状态：没做完：原因」，做完写提交号。';
    expect(statusSummaryOf(reply)).toBe(reply);
  });

  it('引号外的句中状态照认，从它起截', () => {
    expect(statusSummaryOf('照「状态：做完」的格式写：状态：做完，提交 abc1234')).toBe(
      '状态：做完，提交 abc1234',
    );
  });
});

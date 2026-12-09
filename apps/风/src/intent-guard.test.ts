// 早停判定的窄规则单测：只认「我先 / 接下来 / 让我」这类打算开头，正常交报告不误判。
import { describe, expect, it } from 'vitest';
import { isIntentOnlyReply, isUnfinishedReport } from './intent-guard.ts';

describe('isIntentOnlyReply', () => {
  it('命中「我先 / 接下来 / 让我」这类下一步打算开头', () => {
    expect(isIntentOnlyReply('我先读取任务卡内容，看看里面有什么具体要求')).toBe(true);
    expect(isIntentOnlyReply('  让我确认一下路径，再动手修改  ')).toBe(true);
    expect(isIntentOnlyReply('接下来我会检查测试日志和报错')).toBe(true);
    expect(isIntentOnlyReply('下一步要补单测和验证命令')).toBe(true);
  });

  it('交代了结果就不算只说打算', () => {
    expect(isIntentOnlyReply('我先读取任务卡，已完成读取')).toBe(false);
    expect(isIntentOnlyReply('接下来是最终报告：改动已完成，退出码 0')).toBe(false);
    expect(isIntentOnlyReply('让我把结果写进报告')).toBe(false);
  });

  it('正常交报告的回复不误判', () => {
    expect(
      isIntentOnlyReply('已完成修改：cli.ts 加了早停判定，cli.test.ts 补了单测，退出码都是 0。'),
    ).toBe(false);
    expect(isIntentOnlyReply('done')).toBe(false);
    expect(isIntentOnlyReply('')).toBe(false);
    expect(isIntentOnlyReply('   ')).toBe(false);
  });

  it('不是打算开头的正文不误判', () => {
    expect(isIntentOnlyReply('读取任务卡内容，看看里面有什么具体要求')).toBe(false);
    expect(isIntentOnlyReply('我需要先检查一下再动手')).toBe(false);
  });

  it('中文打算开头「第一步」只说打算也算', () => {
    expect(isIntentOnlyReply('第一步只拿到文档，继续读…')).toBe(true);
  });
});

describe('isUnfinishedReport', () => {
  it('「状态：没做完」且带续做词算没做完', () => {
    expect(isUnfinishedReport('状态：没做完：核心源码还没读，继续读…')).toBe(true);
  });

  it('「状态：没做完」但真卡住（缺权限）不算', () => {
    expect(isUnfinishedReport('状态：没做完：缺权限')).toBe(false);
  });

  it('「状态：查到一半」带续做词算没做完', () => {
    expect(isUnfinishedReport('状态：查到一半。继续读 Marvis 等回答，判完成段后再收尾')).toBe(true);
  });

  it('行首带 ** 的「状态：做到一半」带续做词算没做完', () => {
    expect(isUnfinishedReport('**状态**：做到一半，下一步继续调工具')).toBe(true);
  });

  it('「状态：查到一半」但真卡住（浏览器没开）不催', () => {
    // 与上一条同带续做词、同是查到一半，只因卡住词命中就不催，证明卡住词优先。
    expect(isUnfinishedReport('状态：查到一半，浏览器没开，继续等')).toBe(false);
  });

  it('已做完的交回不算', () => {
    expect(isUnfinishedReport('状态：做完')).toBe(false);
  });
});

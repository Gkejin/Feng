// 早停判定的窄规则单测：只认「我先 / 接下来 / 让我」这类打算开头，正常交报告不误判。
import { describe, expect, it } from 'vitest';
import { INTENT_ONLY_NUDGE, isIntentOnlyReply, isUnfinishedReport } from './intent-guard.ts';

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

  it('泛词「要不要改」「写范围外」不带停下语境仍照旧催', () => {
    // t2144 复审：只说打算、没调工具的回复逃过催促会提前收工，撤掉这三条会变红。
    expect(isIntentOnlyReply('先看看 foo.ts 要不要改')).toBe(true);
    expect(isIntentOnlyReply('接下来先查下哪些文件在写范围外再动手')).toBe(true);
    expect(isUnfinishedReport('状态：没做完：核心代码还没读，下一步继续看 bar.ts 要不要改')).toBe(
      true,
    );
  });

  it('正文里明确征询确认的停下等定夺，不催；只说打算的照旧催', () => {
    // t2165 现场：开头命中打算词，正文在等确认/请确认，撤掉这段修正这几条会变红。
    expect(isIntentOnlyReply('先看看要不要改这个，等确认再定')).toBe(false);
    expect(isIntentOnlyReply('先看看要不要改 foo.ts，等确认')).toBe(false);
    expect(isIntentOnlyReply('先读一下 foo.ts')).toBe(true);
    expect(isIntentOnlyReply('我先读一下卡，请确认后再动手')).toBe(false);
    expect(isIntentOnlyReply('接下来拿不准要不要改，是否要改请指挥定')).toBe(false);
  });

  it('等指挥定夺、写到写范围外的不算只说打算', () => {
    // 12-11 t2129：成员按卡停下交回，开头是打算词，但正文在说写范围外要指挥定，不能催。
    expect(isIntentOnlyReply('我先说明：这两份单测在写范围外，要不要改请指挥定。')).toBe(false);
    expect(isIntentOnlyReply('接下来这一步超出写范围了，停下交回等确认')).toBe(false);
    expect(isIntentOnlyReply('下一步要动的文件不在写范围里，请主会话定')).toBe(false);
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

  it('t2129 现场那条按卡停下等指挥定夺的交回不催', () => {
    // 原回复：要改的两份单测落在写范围外，成员没改没提交、停下交回；催了「直接动手」就被当成同意。
    const reply =
      '状态：没做完：需要补的两份单测落在写范围外的两份单测里，还没改、还没提交，停下交回等指挥定夺。';
    expect(isUnfinishedReport(reply)).toBe(false);
    expect(isIntentOnlyReply(reply)).toBe(false);
  });

  it('正文有明确请示词或写范围外配停下语境都不催', () => {
    // 每条都带续做词（还没），只靠等指挥定夺的明确写法才不催，撤掉修复这几条会变红。
    expect(isUnfinishedReport('状态：没做完：要改的文件超出写范围，还没动，停下交回。')).toBe(
      false,
    );
    expect(isUnfinishedReport('状态：没做完：还有一处不在写范围，还没动，等确认后再动。')).toBe(
      false,
    );
    expect(isUnfinishedReport('状态：没做完：要不要改这一份，还没定，请主会话定。')).toBe(false);
    expect(
      isUnfinishedReport('状态：做到一半，碰到卡里写明的停下条件，还没往下走，停下交回。'),
    ).toBe(false);
  });

  it('「等确认」「要不要改」不带明确请示写法仍照旧催', () => {
    expect(isUnfinishedReport('状态：没做完：文件还没动，等确认。')).toBe(true);
    expect(isUnfinishedReport('状态：没做完：这一份要不要改，还没定。')).toBe(true);
  });

  it('没写写范围外、只是打算接着做的照旧催', () => {
    // 与上一条同是「状态：没做完」，只因正文没写写范围外/停下交回，仍然算没做完。
    expect(isUnfinishedReport('状态：没做完：核心源码还没读，继续读…')).toBe(true);
  });
});

describe('INTENT_ONLY_NUDGE', () => {
  it('催促文案写明写范围外和卡里要停下的事不在此列、这句催促不算同意', () => {
    expect(INTENT_ONLY_NUDGE).toContain('写范围外');
    expect(INTENT_ONLY_NUDGE).toContain('停下交回');
    expect(INTENT_ONLY_NUDGE).toContain('不算同意');
    expect(INTENT_ONLY_NUDGE).toContain('直接调用工具把这一步做完');
  });
});

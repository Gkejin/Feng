import { describe, expect, it } from 'vitest';
import { notDoneLineOf } from '../../plugins/dispatch/delivery.mjs';

describe('交回写明没做成', () => {
  it('状态行写没做完、未完成、没完成、卡住、做不了就回那一行', () => {
    expect(notDoneLineOf('说法提醒：清楚。\n\n状态：没做完：没有联网工具\n- 卡在哪')).toBe(
      '状态：没做完：没有联网工具',
    );
    expect(notDoneLineOf('**状态：卡住：等用户给密钥**')).toBe('状态：卡住：等用户给密钥');
    expect(notDoneLineOf('- 状态: 未完成')).toBe('状态: 未完成');
    expect(notDoneLineOf('状态：做不了，缺权限')).toBe('状态：做不了，缺权限');
  });

  it('做完、没写状态、代码块里的「状态：没做完」都不算', () => {
    expect(notDoneLineOf('状态：做完，提交 abc1234')).toBe('');
    expect(notDoneLineOf('改好了，跑过单测')).toBe('');
    expect(notDoneLineOf('状态：做完\n```\n状态：没做完\n```')).toBe('');
    expect(notDoneLineOf('')).toBe('');
  });
});

describe('引号里的状态说法是引文，不是这一轮的状态', () => {
  // 派活提示里写着交回格式；成员把提示原样复述（假成员每轮都这样回）时，
  // 曾把「状态：没做完：原因」当成交回、把做完的件记成卡住，恢复提示也被这条卡住提示顶掉。
  const echoed =
    '收到第 1 轮：交回第一行写「状态：做完」或「状态：没做完：原因」，做完写提交号。\n' +
    '要改的行为如果规格里写明是有意这样的，先别改，停下交回写清冲突。';

  it('复述派活要求里的交回格式不算没做完', () => {
    expect(notDoneLineOf(echoed)).toBe('');
    expect(notDoneLineOf('上次 Marvis 回的是「状态：卡住：等密钥」，这次我改完了')).toBe('');
  });

  it('引号跨行时整行都算引文', () => {
    expect(notDoneLineOf('他原话是「前面一段\n状态：没做完：等别人\n」我这边做完了')).toBe('');
  });

  it('引号外另写的状态照认', () => {
    expect(notDoneLineOf(`${echoed}\n\n状态：没做完：没有联网工具`)).toBe(
      '状态：没做完：没有联网工具',
    );
    expect(notDoneLineOf('按「状态：做完」的格式交回：状态：没做完：缺权限')).toBe(
      '状态：没做完：缺权限',
    );
  });
});

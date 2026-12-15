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

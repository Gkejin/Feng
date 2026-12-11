import { describe, expect, it } from 'vitest';
import { knowledgeFailure, plainReason, stillShowing } from './knowledge-failure';

const HINT = '点上面的「换一个文件夹」看看选对没有';

describe('知识库出错说真实原因', () => {
  it('超时说等太久，不再说资料文件夹读不了', () => {
    const text = knowledgeFailure(
      '没能刷新资料',
      new Error('插件命令超时：knowledge/command knowledge'),
      HINT,
    );
    expect(text).toBe('没能刷新资料：等太久没有回话，稍后再试');
  });

  it('后台没连上就说没连上', () => {
    const text = knowledgeFailure(
      '没能搜索图片',
      new Error(
        "Error invoking remote method 'knowledge': Error: 基座连接已关闭，插件命令没发出去。",
      ),
      HINT,
    );
    expect(text).toBe('没能搜索图片：风的后台没连上，稍后再试');
  });

  it('别的原因照原话说，再接上怎么办', () => {
    const text = knowledgeFailure(
      '没能刷新资料',
      new Error('ENOENT: no such file or directory'),
      HINT,
    );
    expect(text).toBe(`没能刷新资料：找不到这个文件或文件夹。${HINT}`);
  });
});

describe('超时和英文原文', () => {
  it('后台说搜得太久、等得太久也认成超时，不引去刷新资料，说调用方给的那句', () => {
    for (const reason of ['这次搜得太久，先停下了', '等得太久没有回话']) {
      const text = knowledgeFailure(
        '没能找原文',
        new Error(reason),
        '先到「全部资料」点「刷新资料」',
        '这次没等到，稍后再点一次「找原文」',
      );
      expect(text).toBe('没能找原文：这次没等到，稍后再点一次「找原文」');
      expect(text).not.toContain('刷新资料');
    }
  });

  it('认不出的英文报错不往界面上贴原文', () => {
    const text = knowledgeFailure('没能刷新资料', new Error('Something broke badly'), HINT);
    expect(text).toBe(`没能刷新资料：出了没认出来的错。${HINT}`);
    expect(plainReason(new Error('没能读设置：Something broke'))).toBe(
      '没能读设置：出了没认出来的错',
    );
    expect(plainReason(new Error('资料文件夹不存在'))).toBe('资料文件夹不存在');
  });
});

describe('连点两篇笔记，前一篇晚回的相关笔记不串过来', () => {
  it('回来时点开的还是它才显示', () => {
    expect(stillShowing('n1', 'n1')).toBe(true);
    expect(stillShowing('n1', 'n2')).toBe(false);
    expect(stillShowing('n1', null)).toBe(false);
  });
});

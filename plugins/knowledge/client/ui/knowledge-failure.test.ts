import { describe, expect, it } from 'vitest';
import { knowledgeFailure, stillShowing } from './knowledge-failure';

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

describe('连点两篇笔记，前一篇晚回的相关笔记不串过来', () => {
  it('回来时点开的还是它才显示', () => {
    expect(stillShowing('n1', 'n1')).toBe(true);
    expect(stillShowing('n1', 'n2')).toBe(false);
    expect(stillShowing('n1', null)).toBe(false);
  });
});

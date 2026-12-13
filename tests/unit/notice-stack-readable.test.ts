import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  liftAboveObstacles,
  NOTICE_GAP,
} from '../../apps/ui/src/components/status/notice-placement';
import { noticePieces, splitNoticeLines } from '../../apps/ui/src/components/status/notice-text';

// t1988：提示条读得懂（字号不小于正文、按换行分现象和说明、长对象名截断），也不盖住插件出错条。
describe('提示条按换行分两行', () => {
  it('带换行：第一行是加粗的现象，其余是说明', () => {
    expect(splitNoticeLines('「周报」卡住了\n已经提醒一次，还不动可以换人。')).toEqual({
      title: '「周报」卡住了',
      body: '已经提醒一次，还不动可以换人。',
    });
  });

  it('说明里再有换行就并成一段', () => {
    expect(splitNoticeLines('出错了\n第一句。\n第二句。').body).toBe('第一句。 第二句。');
  });

  it('不带换行：照旧一段', () => {
    expect(splitNoticeLines('已恢复派活')).toEqual({
      title: null,
      body: '已恢复派活',
    });
  });

  it('换行前或后是空的：照旧一段，不出空的加粗行', () => {
    expect(splitNoticeLines('\n只有说明')).toEqual({
      title: null,
      body: '只有说明',
    });
    expect(splitNoticeLines('只有现象\n')).toEqual({
      title: null,
      body: '只有现象',
    });
  });
});

describe('提示条一行里的段', () => {
  it('「」对象名单独成段，数字连单位单独成段', () => {
    expect(noticePieces('「整理销售数据」等了 12 分钟')).toEqual([
      { kind: 'name', value: '「整理销售数据」' },
      { kind: 'text', value: '等了 ' },
      { kind: 'num', value: '12 分钟' },
    ]);
  });

  it('没有对象名和数字：整行一段', () => {
    expect(noticePieces('已恢复派活')).toEqual([{ kind: 'text', value: '已恢复派活' }]);
  });
});

describe('提示条那一摞不盖住插件出错条', () => {
  const viewport = 1000;
  // 栈默认离窗底 120，条高 60：占 y820–880。
  const stack = { left: 300, top: 820, width: 480, height: 60 };

  it('没有出错条：位置不变', () => {
    expect(liftAboveObstacles(stack, 120, [], viewport)).toBe(120);
  });

  it('出错条和栈叠上：栈底边抬到出错条上沿再往上 8', () => {
    const fault = { left: 200, top: 800, width: 700, height: 72 };
    const bottom = liftAboveObstacles(stack, 120, [fault], viewport);
    expect(bottom).toBe(viewport - fault.top + NOTICE_GAP);
    // 抬完以后栈的下沿在出错条上沿上方
    expect(viewport - bottom).toBeLessThanOrEqual(fault.top - NOTICE_GAP);
  });

  it('出错条在别的位置、横向不叠：位置不变', () => {
    const toast = { left: 820, top: 820, width: 160, height: 80 };
    expect(liftAboveObstacles(stack, 120, [toast], viewport)).toBe(120);
  });

  it('抬一次又叠上上面那条：接着抬，直到谁也不叠', () => {
    const lower = { left: 300, top: 840, width: 480, height: 40 };
    const upper = { left: 300, top: 760, width: 480, height: 72 };
    const bottom = liftAboveObstacles(stack, 120, [lower, upper], viewport);
    expect(bottom).toBe(viewport - upper.top + NOTICE_GAP);
  });

  it('抬到窗外也放不下：不再抬', () => {
    const tall = { left: 300, top: 20, width: 480, height: 900 };
    expect(liftAboveObstacles(stack, 120, [tall], viewport)).toBe(120);
  });
});

describe('提示条字号不小于正文', () => {
  const css = readFileSync(
    new URL('../../apps/ui/src/styles/workspace.css', import.meta.url),
    'utf8',
  );
  const block = (selector: string, text: string): string => {
    const start = text.indexOf(`\n${selector} {`);
    expect(start).toBeGreaterThanOrEqual(0);
    return text.slice(start, text.indexOf('}', start));
  };

  it('共用提示条用正文字号', () => {
    expect(block('.app-notice', css)).toContain('font-size: var(--text-base)');
  });

  it('批准提示条也用正文字号', () => {
    const approvals = readFileSync(
      new URL('../../plugins/approvals/client/ui/approvals.css', import.meta.url),
      'utf8',
    );
    expect(block('.approval-notice', approvals)).toContain('font-size: var(--text-base)');
  });

  it('长对象名截断、不折行', () => {
    const name = block('.app-notice-name', css);
    expect(name).toContain('text-overflow: ellipsis');
    expect(name).toContain('white-space: nowrap');
  });
});

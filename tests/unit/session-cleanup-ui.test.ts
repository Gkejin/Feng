import { describe, expect, it } from 'vitest';
import {
  cleanableCount,
  cleanableIdsOf,
  cleanedText,
  groupKept,
  isExecutionCli,
  keptText,
  summarize,
  summaryText,
} from '../../plugins/session-cleanup/client/ui/summary';

const row = (cli: string, bytes: number, status = '可清理') => ({ cli, bytes, status });

describe('清理帮手对话：按程序汇总', () => {
  it('风、Antigravity、Marvis 三家都认，Claude 和别的不认', () => {
    expect(isExecutionCli('风')).toBe(true);
    expect(isExecutionCli(' Antigravity ')).toBe(true);
    expect(isExecutionCli('marvis')).toBe(true);
    expect(isExecutionCli('claude')).toBe(false);
    expect(isExecutionCli('')).toBe(false);
  });

  it('按风、Antigravity、Marvis 的顺序各一行，只列有对话的，条数和大小加起来', () => {
    const rows = summarize([
      row('marvis', 0),
      row('风', 300 * 1024 * 1024),
      row('antigravity', 2 * 1024 * 1024, '在跑'),
      row('风', 111 * 1024 * 1024),
      row('claude', 5),
    ]);
    expect(rows).toEqual([
      { cli: '风', label: '风', count: 2, bytes: 411 * 1024 * 1024, cleanable: 2 },
      { cli: 'antigravity', label: 'Antigravity', count: 1, bytes: 2 * 1024 * 1024, cleanable: 0 },
      { cli: 'marvis', label: 'Marvis', count: 1, bytes: 0, cleanable: 1 },
    ]);
    expect(summarize([])).toEqual([]);
  });

  it('汇总那行写条数和大小；读不到大小只写条数', () => {
    expect(summaryText({ count: 1690, bytes: 411 * 1024 * 1024 })).toBe('1690 条 · 411 MB');
    expect(summaryText({ count: 3, bytes: 1.5 * 1024 * 1024 })).toBe('3 条 · 1.5 MB');
    expect(summaryText({ count: 2, bytes: 2048 })).toBe('2 条 · 2 KB');
    expect(summaryText({ count: 21, bytes: 0 })).toBe('21 条');
    expect(summaryText({ count: 5, bytes: 3 * 1024 * 1024 * 1024 })).toBe('5 条 · 3.0 GB');
  });

  it('「全部清掉」的条数是三家可清理的加起来，Claude 的不算', () => {
    expect(
      cleanableCount([row('风', 1), row('风', 1, '在跑'), row('marvis', 1), row('claude', 1)]),
    ).toBe(2);
  });
});

describe('清理帮手对话：某一家的「全部删除」', () => {
  it('只带这一家状态是「可清理」的会话号，大小写不分，别家和 Claude 的不带', () => {
    const sessions = [
      { id: 'f1', cli: '风', bytes: 1, status: '可清理' },
      { id: 'f2', cli: '风', bytes: 1, status: '在跑' },
      { id: 'a1', cli: 'Antigravity', bytes: 1, status: '可清理' },
      { id: 'm1', cli: 'marvis', bytes: 1, status: '可清理' },
      { id: 'f3', cli: ' 风 ', bytes: 1, status: '可清理' },
      { id: 'c1', cli: 'claude', bytes: 1, status: '可清理' },
    ];
    expect(cleanableIdsOf(sessions, '风')).toEqual(['f1', 'f3']);
    expect(cleanableIdsOf(sessions, 'antigravity')).toEqual(['a1']);
    expect(cleanableIdsOf(sessions, 'Marvis')).toEqual(['m1']);
    expect(cleanableIdsOf(sessions, 'claude')).toEqual([]);
  });
});

describe('清理帮手对话：结果和留下的按原因归拢', () => {
  it('清掉的只写实际清到的程序', () => {
    expect(
      cleanedText([{ cli: '风' }, { cli: 'antigravity' }, { cli: 'marvis' }, { cli: '风' }]),
    ).toBe(
      '清掉了 4 条：风的进了回收站，能从那里还原；Antigravity 和 Marvis 的由它们自己删，不能还原',
    );
    expect(cleanedText([{ cli: '风' }])).toBe('清掉了 1 条：风的进了回收站，能从那里还原');
    expect(cleanedText([{ cli: 'marvis' }, { cli: 'marvis' }])).toBe(
      '清掉了 2 条：Marvis 的由它自己删，不能还原',
    );
  });

  it('留下的按原因数条数，先出现的原因排前面，不逐条列', () => {
    const groups = groupKept([
      { cli: '风', reason: '在跑' },
      { cli: 'marvis', reason: '待派队列里还要接着用' },
      { cli: '风', reason: '在跑' },
      { cli: 'claude', reason: 'Claude 的会话由用户自己删' },
      { cli: '风', reason: '' },
    ]);
    expect(groups).toEqual([
      { reason: '在跑', count: 2 },
      { reason: '待派队列里还要接着用', count: 1 },
      { reason: '没说原因', count: 1 },
    ]);
    expect(keptText(groups)).toBe('留下 4 条：在跑 2 条、待派队列里还要接着用 1 条、没说原因 1 条');
    expect(keptText([])).toBe('');
  });
});

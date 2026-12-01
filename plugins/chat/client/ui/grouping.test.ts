import { describe, expect, it } from 'vitest';
import { type TimelineItem } from '@host';
import { buildEntries, turnsOf } from './grouping';

function item(partial: Partial<TimelineItem> & { id: string }): TimelineItem {
  return {
    sessionId: 's-1',
    memberId: 'claude',
    role: 'message',
    text: '',
    at: 1,
    seq: 1,
    round: 1,
    updatedAt: partial.at ?? 1,
    streaming: false,
    detail: {},
    ...partial,
  };
}

describe('时间线分组', () => {
  it('你说的话一行，成员一轮一行；别人插进来也不打散，工具调用和计划收进一条执行条', () => {
    const entries = buildEntries([
      item({ id: 'u1', memberId: 'user', role: 'user', at: 1, seq: 1 }),
      item({ id: 'a1', at: 2, seq: 2, text: '我先看看' }),
      item({ id: 'b1', memberId: 'codex', at: 3, seq: 3, text: '我也看看' }),
      item({ id: 'a2', role: 'tool_call', at: 4, seq: 4, text: '读文件' }),
      item({ id: 'a3', role: 'plan', at: 5, seq: 5 }),
      item({ id: 'a4', role: 'usage', at: 6, seq: 6 }),
      item({ id: 'a5', role: 'config', at: 7, seq: 7, text: '切换到「计划」模式' }),
      item({ id: 'a6', at: 8, seq: 8, text: '看完了' }),
    ]);
    expect(entries.map((entry) => entry.kind)).toEqual(['user', 'turn', 'turn']);
    const turn = entries[1];
    if (turn?.kind !== 'turn') {
      throw new Error('第二行应是成员一轮');
    }
    expect(turn.memberId).toBe('claude');
    expect(turn.blocks.map((block) => block.kind)).toEqual(['text', 'work', 'notice', 'text']);
    const bar = turn.blocks[1];
    expect(bar?.kind === 'work' ? [bar.steps.length, bar.plan?.id] : null).toEqual([1, 'a3']);
    expect(turn.usage?.id).toBe('a4');
  });

  it('不知道轮次的老消息不跨过你说的话往回并', () => {
    const entries = buildEntries([
      item({ id: 'u1', memberId: 'user', role: 'user', round: 0, at: 1 }),
      item({ id: 'a1', round: 0, at: 2, seq: 2 }),
      item({ id: 'u2', memberId: 'user', role: 'user', round: 0, at: 3, seq: 3 }),
      item({ id: 'a2', round: 0, at: 4, seq: 4 }),
    ]);
    expect(entries.map((entry) => entry.kind)).toEqual(['user', 'turn', 'user', 'turn']);
  });

  it('同一成员换了一轮另起一行', () => {
    const entries = buildEntries([
      item({ id: 'a1', round: 1, at: 1 }),
      item({ id: 'a2', round: 2, at: 2, seq: 2 }),
    ]);
    expect(entries).toHaveLength(2);
  });

  it('接手提示排在新成员那一轮最前面，轮次号对不上也并进同一轮', () => {
    const entries = buildEntries([
      item({ id: 'h1', memberId: 'codex', role: 'handoff', round: 1, at: 1, text: '前情提要：' }),
      item({
        id: 'c1',
        memberId: 'codex',
        role: 'message',
        round: 0,
        at: 2,
        seq: 2,
        text: '接着做',
      }),
    ]);
    expect(entries).toHaveLength(1);
    const turn = entries[0];
    if (turn?.kind !== 'turn') {
      throw new Error('接手提示应和成员的话收在同一轮');
    }
    expect(turn.blocks.map((block) => block.kind)).toEqual(['handoff', 'text']);
  });

  it('应用以自己的名义说的话单独一行', () => {
    const entries = buildEntries([
      item({ id: 'app-health-1', memberId: 'app', at: 1, text: '这台电脑上第一次打开。' }),
      item({ id: 'a1', at: 2, seq: 2, text: '我来试试' }),
    ]);
    expect(entries.map((entry) => entry.kind)).toEqual(['app', 'turn']);
    const app = entries[0];
    expect(app?.kind === 'app' ? app.item.text : null).toBe('这台电脑上第一次打开。');
  });

  it('一问多答：两位成员对同一句各答一轮，并成一行，排在先开口那位的位置', () => {
    const entries = buildEntries([
      item({ id: 'u1', memberId: 'user', role: 'user', at: 1, askId: 'ask-1' }),
      item({ id: 'c1', memberId: 'claude', at: 2, seq: 2, askId: 'ask-1', text: '甲' }),
      item({ id: 'g1', memberId: 'gemini', at: 3, seq: 3, askId: 'ask-1', text: '乙' }),
      item({ id: 'c2', memberId: 'claude', round: 2, at: 4, seq: 4, text: '我再说一句' }),
    ]);
    expect(entries.map((entry) => entry.kind)).toEqual(['user', 'ask', 'turn']);
    const ask = entries[1];
    if (ask?.kind !== 'ask') {
      throw new Error('同一编号的两轮应并成一问多答');
    }
    expect(ask.askId).toBe('ask-1');
    expect(ask.key).toBe('ask:ask-1');
    // 排在先开口那位的位置：时间和轮次顺序都照他那轮
    expect(ask.at).toBe(2);
    expect(ask.turns.map((turn) => [turn.memberId, turn.round])).toEqual([
      ['claude', 1],
      ['gemini', 1],
    ]);
    expect(ask.turns.map((turn) => turn.blocks.length)).toEqual([1, 1]);
    // 后面同一成员第二轮照旧单独一行，不被并进来
    const next = entries[2];
    expect(next?.kind === 'turn' ? [next.memberId, next.round] : null).toEqual(['claude', 2]);
  });

  it('一问多答：同一编号只有一位开口，照普通一轮放，不并排', () => {
    const entries = buildEntries([
      item({ id: 'u1', memberId: 'user', role: 'user', at: 1, askId: 'ask-1' }),
      item({ id: 'c1', memberId: 'claude', at: 2, seq: 2, askId: 'ask-1', text: '只有我说了' }),
    ]);
    expect(entries.map((entry) => entry.kind)).toEqual(['user', 'turn']);
    expect(turnsOf(entries[1] ?? entries[0]!)).toHaveLength(1);
  });

  it('没有 askId：两位成员各答一轮照旧各占一行', () => {
    const entries = buildEntries([
      item({ id: 'u1', memberId: 'user', role: 'user', at: 1 }),
      item({ id: 'c1', memberId: 'claude', at: 2, seq: 2, text: '甲' }),
      item({ id: 'g1', memberId: 'gemini', at: 3, seq: 3, text: '乙' }),
    ]);
    expect(entries.map((entry) => entry.kind)).toEqual(['user', 'turn', 'turn']);
    expect(entries.map((entry) => turnsOf(entry).length)).toEqual([0, 1, 1]);
  });
});

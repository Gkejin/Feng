import { describe, expect, it } from 'vitest';
import { type TimelineItem } from '@host';
import {
  buildEntries,
  findRow,
  foldRows,
  isRewound,
  laterCounts,
  turnsOf,
  type Entry,
  type Row,
} from './grouping';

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

  it('成员出错的行按提示行显示，不当成员说的话', () => {
    const entries = buildEntries([
      item({ id: 'a1', memberId: 'codex', at: 1, text: '我先看看' }),
      item({
        id: 'a2',
        memberId: 'codex',
        role: 'member_error',
        at: 2,
        seq: 2,
        text: 'Codex 出错了：模型服务的密钥不对',
        detail: { memberId: 'codex', settingTarget: 'models.services' },
      }),
    ]);
    const turn = entries[0];
    expect(turn?.kind === 'turn' ? turn.blocks.map((block) => block.kind) : null).toEqual([
      'text',
      'notice',
    ]);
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

describe('回到这句之前：收起的连成一段', () => {
  const said = (id: string, at: number, rewound = false): TimelineItem =>
    item({ id, memberId: 'user', role: 'user', at, rewound });

  /** 一句话收起了，它后面那轮也收起，再后面一轮还在。 */
  const foldable = (): readonly Entry[] =>
    buildEntries([
      said('u1', 1),
      said('u2', 2, true),
      item({
        id: 'a1',
        memberId: 'claude',
        round: 2,
        at: 3,
        seq: 3,
        text: '这轮收起了',
        rewound: true,
      }),
      item({ id: 'a2', memberId: 'claude', round: 3, at: 4, seq: 4, text: '这轮还在' }),
    ]);

  const foldOf = (rows: readonly Row[], index: number): Extract<Row, { kind: 'fold' }> => {
    const row = rows[index];
    if (row?.kind !== 'fold') {
      throw new Error(`第 ${index} 行应是折起的一段`);
    }
    return row;
  };

  it('收起的这句话和它后面那轮连成一段，折成一行；没展开时不铺里面的行', () => {
    const entries = foldable();
    expect(entries.map((entry) => entry.kind)).toEqual(['user', 'user', 'turn', 'turn']);
    const rows = foldRows(entries, new Set<string>());
    expect(rows.map((row) => row.kind)).toEqual(['entry', 'fold', 'entry']);
    const fold = foldOf(rows, 1);
    expect(fold.key).toBe('fold:u2');
    // 收起从哪句话起：这段第一行的编号
    expect(fold.messageId).toBe('u2');
    expect(fold.at).toBe(2);
    expect(fold.open).toBe(false);
    expect(fold.entries.map((entry) => entry.key)).toEqual(['u2', 'turn:claude:2']);
    expect(rows.filter((row) => row.kind === 'entry')).toHaveLength(2);
  });

  it('展开以后那几行跟在折行后面，照收起的样子画', () => {
    const rows = foldRows(foldable(), new Set(['fold:u2']));
    expect(rows.map((row) => row.kind)).toEqual(['entry', 'fold', 'entry', 'entry', 'entry']);
    expect(foldOf(rows, 1).open).toBe(true);
    const inside = rows.slice(2, 4);
    expect(inside.map((row) => (row.kind === 'entry' ? row.key : ''))).toEqual([
      'u2',
      'turn:claude:2',
    ]);
    expect(inside.map((row) => (row.kind === 'entry' ? row.rewound : false))).toEqual([true, true]);
    const outside = rows[4];
    expect(outside?.kind === 'entry' ? [outside.key, outside.rewound] : null).toEqual([
      'turn:claude:3',
      false,
    ]);
  });

  it('一问多答只有部分成员那轮收起时不算收起', () => {
    const entries = buildEntries([
      said('u1', 1),
      item({
        id: 'c1',
        memberId: 'claude',
        round: 2,
        at: 2,
        seq: 2,
        askId: 'ask-1',
        text: '甲',
        rewound: true,
      }),
      item({
        id: 'g1',
        memberId: 'gemini',
        round: 1,
        at: 3,
        seq: 3,
        askId: 'ask-1',
        text: '乙',
      }),
    ]);
    expect(entries.map((entry) => entry.kind)).toEqual(['user', 'ask']);
    const ask = entries[1];
    if (ask === undefined) {
      throw new Error('第二行应是一问多答');
    }
    expect(isRewound(ask)).toBe(false);
    // 没收全那轮就照常单占一行，不并进折起的段
    const rows = foldRows(entries, new Set<string>());
    expect(rows.map((row) => row.kind)).toEqual(['entry', 'entry']);
    const kept = rows[1];
    expect(kept?.kind === 'entry' ? [kept.entry.kind, kept.rewound] : null).toEqual(['ask', false]);
  });

  it('一问多答每一位都收起才算收起', () => {
    const entries = buildEntries([
      said('u1', 1, true),
      item({
        id: 'c1',
        memberId: 'claude',
        round: 2,
        at: 2,
        seq: 2,
        askId: 'ask-1',
        text: '甲',
        rewound: true,
      }),
      item({
        id: 'g1',
        memberId: 'gemini',
        round: 1,
        at: 3,
        seq: 3,
        askId: 'ask-1',
        text: '乙',
        rewound: true,
      }),
    ]);
    const ask = entries[1];
    expect(ask?.kind === 'ask' ? ask.turns.length : 0).toBe(2);
    expect(ask !== undefined && isRewound(ask)).toBe(true);
    const rows = foldRows(entries, new Set<string>());
    expect(rows.map((row) => row.kind)).toEqual(['fold']);
    expect(foldOf(rows, 0).entries.map((entry) => entry.key)).toEqual(['u1', 'ask:ask-1']);
  });

  it('要找的行在一段收着的里面时，回那一段的编号让界面先展开', () => {
    const rows = foldRows(foldable(), new Set<string>());
    expect(findRow(rows, (entry) => entry.key === 'turn:claude:2')).toEqual({
      kind: 'fold',
      key: 'fold:u2',
    });
    expect(findRow(rows, (entry) => entry.key === 'u1')).toEqual({ kind: 'row', index: 0 });
    expect(findRow(rows, () => false)).toBeNull();
    // 展开以后就是普通一行，滚到它本身
    const opened = foldRows(foldable(), new Set(['fold:u2']));
    expect(findRow(opened, (entry) => entry.key === 'u2')).toEqual({ kind: 'row', index: 2 });
  });

  it('写「从这句起的 N 条」时不数收起的行', () => {
    const entries = buildEntries([
      said('u1', 1),
      item({
        id: 'a1',
        memberId: 'claude',
        round: 1,
        at: 2,
        seq: 2,
        text: '收起了',
        rewound: true,
      }),
      item({ id: 'a2', memberId: 'claude', round: 2, at: 3, seq: 3, text: '还在' }),
      item({ id: 'a3', memberId: 'claude', round: 3, at: 4, seq: 4, text: '也还在' }),
      said('u2', 5),
    ]);
    const counts = laterCounts(entries);
    // u1 后面那轮收起，只数没收起的两轮和 u2
    expect(counts.get('u1')).toBe(3);
    expect(counts.get('u2')).toBe(0);
  });
});

describe('执行条用时起点（真机复测第 2 条）', () => {
  const workOf = (entries: readonly Entry[]) =>
    turnsOf(entries.at(-1) ?? entries[0]!)[0]?.blocks.find((block) => block.kind === 'work');

  it('有你说的话：从那句话起算，模型先想的那段也算进去', () => {
    const entries = buildEntries([
      item({ id: 'u1', memberId: 'user', role: 'user', at: 1_000, seq: 1 }),
      item({ id: 't1', role: 'thought', at: 14_000, seq: 2 }),
      item({ id: 'c1', role: 'tool_call', at: 15_000, updatedAt: 15_500, seq: 3 }),
    ]);
    expect(workOf(entries)).toMatchObject({ kind: 'work', startedAt: 1_000 });
  });

  it('派活起的对话没有你说的话：从建对话的时刻起算；第二轮从上一轮回完起算', () => {
    const items = [
      item({ id: 'c1', role: 'tool_call', at: 15_000, seq: 1 }),
      item({ id: 'm1', at: 16_000, seq: 2, text: '做完' }),
    ];
    expect(workOf(buildEntries(items, 2_000))).toMatchObject({ startedAt: 2_000 });
    const second = buildEntries(
      [...items, item({ id: 'c2', role: 'tool_call', at: 30_000, seq: 3, round: 2 })],
      2_000,
    );
    expect(workOf(second)).toMatchObject({ startedAt: 16_000 });
  });

  it('不知道起点（建对话时刻是 0、也没你说的话）：退回这一轮第一条', () => {
    const entries = buildEntries([item({ id: 'c1', role: 'tool_call', at: 15_000, seq: 1 })]);
    expect(workOf(entries)).toMatchObject({ startedAt: 15_000 });
  });
});

describe('思考并成一行（走查第 65 条）', () => {
  const thoughtOf = (entries: readonly Entry[]) =>
    turnsOf(entries.at(-1) ?? entries[0]!)[0]?.blocks.filter((block) => block.kind === 'thought');

  it('一轮里每次调模型的思考并成一行，放在第一次思考的位置，不在执行条下面往下堆', () => {
    const entries = buildEntries([
      item({ id: 'u1', memberId: 'user', role: 'user', at: 1, seq: 1 }),
      item({ id: 't1', role: 'thought', at: 2, updatedAt: 5_000, seq: 2 }),
      item({ id: 'c1', role: 'tool_call', at: 6_000, seq: 3 }),
      item({ id: 't2', role: 'thought', at: 7_000, updatedAt: 9_000, seq: 4 }),
      item({ id: 'c2', role: 'tool_call', at: 10_000, seq: 5 }),
      item({ id: 't3', role: 'thought', at: 11_000, updatedAt: 12_000, seq: 6 }),
      item({ id: 'm1', at: 13_000, seq: 7, text: '答完了' }),
    ]);
    const blocks = turnsOf(entries.at(-1)!)[0]!.blocks;
    expect(blocks.map((block) => block.kind)).toEqual(['thought', 'work', 'text']);
    expect(thoughtOf(entries)).toMatchObject([
      { kind: 'thought', item: { id: 't1' }, active: false },
    ]);
    const [merged] = thoughtOf(entries) ?? [];
    expect(merged?.kind === 'thought' ? merged.items.map((entry) => entry.id) : []).toEqual([
      't1',
      't2',
      't3',
    ]);
  });

  it('只有这一轮最新那条正是还在长的思考，才算「思考中」；前面几段还挂着 streaming 也不算', () => {
    const thinking = buildEntries([
      item({ id: 't1', role: 'thought', at: 1, seq: 1, streaming: true }),
      item({ id: 'c1', role: 'tool_call', at: 2, seq: 2 }),
      item({ id: 't2', role: 'thought', at: 3, seq: 3, streaming: true }),
    ]);
    expect(thoughtOf(thinking)).toMatchObject([{ active: true }]);
    const acting = buildEntries([
      item({ id: 't1', role: 'thought', at: 1, seq: 1, streaming: true }),
      item({ id: 'c1', role: 'tool_call', at: 2, seq: 2 }),
    ]);
    expect(thoughtOf(acting)).toMatchObject([{ active: false }]);
  });
});

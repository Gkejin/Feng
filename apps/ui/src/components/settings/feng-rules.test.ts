import { describe, expect, it } from 'vitest';
import type { FengPromptSection } from '@feng/contracts';
import {
  changedStamp,
  changeText,
  fengRulesEntry,
  fengRulesFrom,
  lineChange,
  lineDiff,
  FENG_RULES_MEMORY_HASH,
  mergedRules,
  MINE_SECTION,
  PREVIEW_SECTION,
  sectionView,
} from './feng-rules';

const section = (
  name: string,
  text: string,
  extra: Partial<FengPromptSection> = {},
): FengPromptSection => ({
  name,
  path: 'C:/风/' + name,
  text,
  chars: text.length,
  digest: 'd-' + name,
  ...extra,
});

describe('风的固定规矩：设置页那一块', () => {
  it('派活固定规矩算你加的，其余各段拼成内置；技能索引一起带上', () => {
    const state = fengRulesFrom(
      [section('风的工作方式', '先想清楚\r\n再动手\n'), section(MINE_SECTION, '中文报告')],
      { text: '', chars: 0, digest: '', skillIndex: '可用技能：甲' },
    );
    expect(state.kind).toBe('ready');
    if (state.kind !== 'ready') return;
    expect(state.builtIn).toBe('先想清楚\n再动手');
    expect(state.mine.name).toBe(MINE_SECTION);
    expect(state.skillIndex).toBe('可用技能：甲');
  });

  it('缺你加的那段、文件不在，都算读不到并给下一步，不露清单和段名', () => {
    const lacksMine = fengRulesFrom([section('风的工作方式', 'x')]);
    expect(lacksMine).toEqual({
      kind: 'failed',
      reason: '风自带的规矩文件不全，重启风试试，还不行就重装一次',
    });
    expect(lacksMine.kind === 'failed' ? lacksMine.reason : '').not.toContain(MINE_SECTION);
    expect(
      fengRulesFrom([section('风的工作方式', '', { missing: true }), section(MINE_SECTION, 'y')]),
    ).toEqual({ kind: 'failed', reason: '风自带的规矩文件少了一份，重启风试试，还不行就重装一次' });
  });

  it('最后发给风的样子：按清单顺序拼，你加的换成稿子，空段不拼，技能索引接在最后', () => {
    const order = [section('风的工作方式', '内置一'), section(MINE_SECTION, '旧的')];
    expect(mergedRules(order, MINE_SECTION, '新的\n', '可用技能：甲')).toBe(
      '内置一\n\n新的\n\n可用技能：甲',
    );
    expect(mergedRules(order, MINE_SECTION, '  ', '')).toBe('内置一');
  });

  it('逐行比：没变的、少了的、多了的按顺序列；改一行算少一行多一行', () => {
    expect(lineDiff('a\nb\nc', 'a\nx\nc\ny')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'x' },
      { kind: 'same', text: 'c' },
      { kind: 'added', text: 'y' },
    ]);
    expect(lineDiff('', 'a')).toEqual([{ kind: 'added', text: 'a' }]);
    expect(lineDiff('a\r\nb', 'a\nb\n')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'same', text: 'b' },
    ]);
  });

  it('按行比多几行少几行；没改写什么时候生效', () => {
    expect(lineChange('a\nb\nc', 'a\nb\nc')).toEqual({ added: 0, removed: 0 });
    expect(lineChange('a\nb', 'a\nb\nc\nd\ne')).toEqual({ added: 3, removed: 0 });
    expect(lineChange('a\nb\nc', 'a\nx\nc\ny')).toEqual({ added: 2, removed: 1 });
    expect(lineChange('a\r\nb', 'a\nb\n')).toEqual({ added: 0, removed: 0 });
    expect(changeText({ added: 0, removed: 0 })).toBe('从下一条消息起生效');
    expect(changeText({ added: 3, removed: 1 })).toBe('比原来多 3 行、少 1 行');
    expect(changeText({ added: 0, removed: 2 })).toBe('比原来少 2 行');
  });

  it('改过的时刻写成月日时分', () => {
    const iso = new Date(2026, 10, 24, 14, 20).toISOString();
    expect(changedStamp(iso)).toBe('11-24 14:20');
    expect(changedStamp('不是时间')).toBe('');
  });

  it('去记忆管理：打开记忆页并选中「派活固定规矩」的地址', () => {
    expect(FENG_RULES_MEMORY_HASH).toBe(`#/memory/feng/${encodeURIComponent(MINE_SECTION)}`);
  });

  it('记忆页右边打开一段：派活固定规矩能改，别的段只读带说明，预览是整份，认不得的说读不到', () => {
    const state = fengRulesFrom(
      [
        section('风的工作方式', '先想清楚'),
        section(MINE_SECTION, '中文报告'),
        section('指挥规矩', '只派活', { note: '只给调度角色，执行件不拼' }),
      ],
      { text: '', chars: 0, digest: '', skillIndex: '可用技能：甲' },
    );
    if (state.kind !== 'ready') throw new Error('应当读到');
    expect(sectionView(state, MINE_SECTION)).toEqual({ kind: 'mine' });
    expect(sectionView(state, '指挥规矩')).toEqual({
      kind: 'builtIn',
      text: '只派活',
      note: '只给调度角色，执行件不拼',
    });
    expect(sectionView(state, '风的工作方式')).toEqual({
      kind: 'builtIn',
      text: '先想清楚',
      note: '',
    });
    expect(sectionView(state, PREVIEW_SECTION)).toEqual({
      kind: 'preview',
      text: ['先想清楚', '中文报告', '只派活', '可用技能：甲'].join('\n\n'),
    });
    expect(sectionView(state, '没有这段')).toEqual({ kind: 'unknown' });
  });

  it('记忆管理插件关着才就地弹出，开着照旧去记忆页；不是数组、空数组都算开着', () => {
    expect(fengRulesEntry(['memory'])).toBe('inline');
    expect(fengRulesEntry(['magpie-agent', 'memory'])).toBe('inline');
    expect(fengRulesEntry(['magpie-agent'])).toBe('memory');
    expect(fengRulesEntry([])).toBe('memory');
    expect(fengRulesEntry(undefined)).toBe('memory');
    expect(fengRulesEntry('memory')).toBe('memory');
  });
});

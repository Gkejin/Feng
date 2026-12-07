import { describe, expect, it } from 'vitest';
import type { MemberOption } from '@host';
import { addresseeOf, filterMentionChoices, mergeMentionChoices } from './useMentionList';

const CLAUDE: MemberOption = { id: 'claude', label: 'Claude Code' };
const CODEX: MemberOption = { id: 'codex', label: 'Codex' };
const MARVIS: MemberOption = { id: 'marvis', label: 'Marvis' };
const GUEST: MemberOption = { id: 'guest', label: '临时帮手' };

describe('点名名单：在册成员和小组成员合成一份（ba8ec62）', () => {
  it('在册成员排前、按登记的先后，小组独有的接在后面', () => {
    const merged = mergeMentionChoices([CLAUDE, CODEX], [GUEST, CODEX]);
    expect(merged.map((choice) => choice.id)).toEqual(['claude', 'codex', 'guest']);
    expect(merged.map((choice) => choice.label)).toEqual(['Claude Code', 'Codex', '临时帮手']);
  });

  it('按编号去重，名字用在册的', () => {
    const merged = mergeMentionChoices(
      [CODEX],
      [{ id: 'codex', label: '小组里改的名' }, { id: 'codex', label: '又一行' }, CLAUDE],
    );
    expect(merged.map((choice) => choice.id)).toEqual(['codex', 'claude']);
    expect(merged[0]?.label).toBe('Codex');
  });

  it('在不在岗先看小组里的写法', () => {
    expect(
      mergeMentionChoices([{ ...CODEX, onDuty: true }], [{ ...CODEX, onDuty: false }])[0]?.onDuty,
    ).toBe(false);
    expect(
      mergeMentionChoices([{ ...CODEX, onDuty: false }], [{ ...CODEX, onDuty: true }])[0]?.onDuty,
    ).toBe(true);
  });

  it('小组里没写在不在岗就用在册的，两边都没写算在岗', () => {
    expect(mergeMentionChoices([{ ...CODEX, onDuty: false }], [CODEX])[0]?.onDuty).toBe(false);
    expect(
      mergeMentionChoices([CODEX], [{ id: 'guest', label: '临时帮手' }]).map(
        (choice) => choice.onDuty,
      ),
    ).toEqual([true, true]);
  });
});

describe('按 @ 后面打的字筛名单（ba8ec62）', () => {
  const choices = mergeMentionChoices([CLAUDE, CODEX, MARVIS, { id: 'feng', label: '风' }], []);

  it('没打字全留', () => {
    expect(filterMentionChoices(choices, '')).toEqual(choices);
    expect(filterMentionChoices(choices, '   ')).toEqual(choices);
  });

  it('忽略空格和大小写', () => {
    expect(filterMentionChoices(choices, 'CLAUDECODE').map((choice) => choice.id)).toEqual([
      'claude',
    ]);
    expect(filterMentionChoices(choices, 'claude code').map((choice) => choice.id)).toEqual([
      'claude',
    ]);
  });

  it('按名字或编号都对得上', () => {
    expect(filterMentionChoices(choices, 'feng').map((choice) => choice.label)).toEqual(['风']);
    expect(filterMentionChoices(choices, '风').map((choice) => choice.id)).toEqual(['feng']);
  });

  it('一条都对不上就一条不留', () => {
    expect(filterMentionChoices(choices, 'nobody')).toEqual([]);
  });
});

describe('没点名时那句也看分工规则的「允许接活」', () => {
  it('在岗但分工规则里没让它接活：说清发出去没人接，带警示', () => {
    const choices = mergeMentionChoices([{ ...CODEX, onDuty: true }], [], { codex: false });
    const line = addresseeOf(choices, 'codex');
    expect(line.warn).toBe(true);
    expect(line.text).toContain('没让它接活');
    expect(line.text).toBe('没点名，发给 Codex，但分工规则里没让它接活，发出去没人接');
  });

  it('在岗又允许接活：照原来说发给谁', () => {
    const choices = mergeMentionChoices([{ ...CODEX, onDuty: true }], [], { codex: true });
    expect(addresseeOf(choices, 'codex')).toEqual({ text: '没点名，发给 Codex', warn: false });
  });

  it('分工规则名单里没有这个成员：当没写，不算关着', () => {
    const choices = mergeMentionChoices([{ ...CODEX, onDuty: true }], [], { claude: false });
    expect(choices[0]?.enabled).toBe(true);
    expect(addresseeOf(choices, 'codex')).toEqual({ text: '没点名，发给 Codex', warn: false });
  });
});

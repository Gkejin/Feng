import { describe, expect, it } from 'vitest';
import {
  carryRows,
  carrySummary,
  CARRY_TASK_LINE,
  defaultCarryPick,
  noticeLifetimeMs,
  savedNotice,
  toggledNotice,
  type MemoryComposeParts,
} from '../../plugins/memory/client/ui/model';

function parts(overrides: Partial<MemoryComposeParts> = {}): MemoryComposeParts {
  return {
    rules: { loaded: true, path: 'D:/我的/通用记忆.md', lines: 42, problem: '' },
    groupNotes: [
      { id: 'n1', label: '周报口径' },
      { id: 'n2', label: '共用约定' },
    ],
    memberNotes: [{ id: 'n3', label: 'Codex 习惯' }],
    ...overrides,
  };
}

describe('记忆页「下次新对话会带上」总览', () => {
  it('收起时一行写全：开着、关着、什么都没有三种', () => {
    expect(carrySummary(parts())).toBe('下次新对话会带上：通用记忆、便签 3 条');
    expect(carrySummary(parts({ rules: { loaded: false, path: '', lines: 0, problem: '' } }))).toBe(
      '通用记忆没开，只带便签 3 条',
    );
    expect(
      carrySummary(
        parts({
          rules: { loaded: false, path: '', lines: 0, problem: '' },
          groupNotes: [],
          memberNotes: [],
        }),
      ),
    ).toBe('下次新对话只带你发的那句话或派活的任务正文');
  });

  it('展开后分项：通用记忆来源和行数、小组便签、成员便签，最后接任务正文', () => {
    expect(carryRows(parts())).toEqual([
      '通用记忆：通用记忆.md，42 行',
      '这个小组的便签（含各小组共用的） 2 条：周报口径、共用约定',
      '这个成员的便签 1 条：Codex 习惯',
      CARRY_TASK_LINE,
    ]);
  });

  it('通用记忆关着、读不到时写清楚', () => {
    expect(carryRows(parts({ rules: { loaded: false, path: '', lines: 0, problem: '' } }))[0]).toBe(
      '通用记忆：「新对话带上通用记忆」关着，不带',
    );
    expect(
      carryRows(parts({ rules: { loaded: true, path: '', lines: 0, problem: '文件不存在' } }))[0],
    ).toBe('通用记忆：文件不存在');
    expect(carryRows(parts({ groupNotes: [], memberNotes: [] })).slice(1, 3)).toEqual([
      '这个小组没有便签（含各小组共用的）',
      '这个成员没有便签',
    ]);
  });

  it('默认选主窗口当前的小组和它的第一个成员，取不到选第一个', () => {
    const groups = [
      { id: 'g1', members: [{ id: 'm1' }] },
      { id: 'g2', members: [{ id: 'm2' }, { id: 'm3' }] },
    ];
    expect(defaultCarryPick(groups, 'g2')).toEqual({ groupId: 'g2', memberId: 'm2' });
    expect(defaultCarryPick(groups, '没有')).toEqual({ groupId: 'g1', memberId: 'm1' });
    expect(defaultCarryPick([], '')).toEqual({ groupId: '', memberId: '' });
  });

  it('保存和开关的提示：开关关着时保存通用记忆带「打开」', () => {
    expect(savedNotice('note', false)).toEqual({
      text: '已保存，下次新对话起带上',
      offerEnable: false,
    });
    expect(savedNotice('rules', true).text).toBe('已保存，下次新对话起带上');
    expect(savedNotice('rules', false)).toEqual({
      text: '已保存。「新对话带上通用记忆」关着，下次新对话不会带上它',
      offerEnable: true,
    });
    expect(savedNotice('other', false).text).toBe('已保存');
    expect(toggledNotice(true).text).toBe('下次新对话起带上通用记忆，已经开着的对话不变');
    expect(toggledNotice(false).text).toBe('下次新对话起不带通用记忆，已经开着的对话不变');
    expect(noticeLifetimeMs(savedNotice('rules', false))).toBeGreaterThan(
      noticeLifetimeMs(savedNotice('note', false)),
    );
  });
});

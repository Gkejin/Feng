import { describe, expect, it } from 'vitest';
import {
  defaultMemberChoices,
  defaultMemberView,
  fallbackText,
  stepChoice,
} from './default-member';

const REGISTRY = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'feng', label: '风' },
  { id: 'antigravity-claude', label: 'Antigravity' },
  { id: 'claude', label: '重复的 Claude' },
];

describe('新会话默认成员', () => {
  it('风排第一；没装的不列，带后缀的编号按前缀认；编号重复只留第一个', () => {
    const choices = defaultMemberChoices(REGISTRY, new Set(['codex', 'antigravity']));
    expect(choices.map((choice) => choice.id)).toEqual(['feng', 'claude']);
    expect(choices[0]?.label).toBe('风');
  });

  it('注册表还没报名单时也有风可选', () => {
    expect(defaultMemberChoices([], new Set())).toEqual([{ id: 'feng', label: '风' }]);
  });

  it('存的成员在名单里就显示它；没存过、空着、不是文字都是风，不算回退', () => {
    const choices = defaultMemberChoices(REGISTRY, new Set());
    expect(defaultMemberView('codex', choices, true)).toEqual({ kind: 'ok', shown: 'codex' });
    expect(defaultMemberView(undefined, choices, true)).toEqual({ kind: 'ok', shown: 'feng' });
    expect(defaultMemberView('', choices, true)).toEqual({ kind: 'ok', shown: 'feng' });
    expect(defaultMemberView(7, choices, true)).toEqual({ kind: 'ok', shown: 'feng' });
  });

  it('存的成员不在名单里（没装好或被移走）：显示成风，并记下原来是谁', () => {
    const choices = defaultMemberChoices(REGISTRY, new Set(['codex']));
    expect(defaultMemberView('codex', choices, true)).toEqual({
      kind: 'fallback',
      shown: 'feng',
      savedId: 'codex',
    });
    expect(defaultMemberView('gone', choices, true)).toMatchObject({ kind: 'fallback' });
    expect(fallbackText('Codex')).toContain('「Codex」');
    expect(fallbackText('Codex')).toContain('改回风');
  });

  it('名单还没读到时不下结论，免得把还没报上来的成员当成用不了', () => {
    const choices = defaultMemberChoices([], new Set());
    expect(defaultMemberView('codex', choices, false)).toEqual({ kind: 'loading' });
    // 存的就是风：不用等名单。
    expect(defaultMemberView('feng', choices, false)).toEqual({ kind: 'ok', shown: 'feng' });
  });

  it('方向键在一排里挪，到头绕回', () => {
    const choices = defaultMemberChoices(REGISTRY, new Set());
    const ids = choices.map((choice) => choice.id);
    expect(stepChoice(choices, ids[0] ?? '', 1)).toBe(ids[1]);
    expect(stepChoice(choices, ids[0] ?? '', -1)).toBe(ids[ids.length - 1]);
    expect(stepChoice(choices, 'nobody', 1)).toBe(ids[0]);
    expect(stepChoice([], 'feng', 1)).toBe('feng');
  });
});

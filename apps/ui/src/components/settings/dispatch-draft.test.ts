import { describe, expect, it } from 'vitest';
import { draftAfterRulesChange } from './dispatch-draft';

const saved = { mainSession: 'butler', members: [{ memberId: 'claude', strengths: '写代码' }] };

describe('分工规则「看和改」开着时后端又推来一份规则', () => {
  it('改到一半的不被冲掉', () => {
    const editing = { ...saved, members: [{ memberId: 'claude', strengths: '写代码、改界面' }] };
    const pushed = { ...saved };
    expect(draftAfterRulesChange(editing, saved, pushed)).toBe(editing);
  });

  it('还没动过就跟着换成新的', () => {
    const pushed = { ...saved, mainSession: 'claude' };
    expect(draftAfterRulesChange({ ...saved }, saved, pushed)).toBe(pushed);
  });
});

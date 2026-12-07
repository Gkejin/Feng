import { describe, expect, it } from 'vitest';
import {
  activeExclusions,
  exitsAllowed,
  keptPassages,
  passageKey,
  toggleExcluded,
} from './ask-exclude';
import { butlerPrompt, type Passage } from './KnowledgeAsk';

function passage(path: string, startLine: number): Passage {
  return {
    path,
    title: path,
    heading: '',
    startLine,
    endLine: startLine,
    text: `${path} 的原文`,
    score: 1,
    matched: [],
  };
}

const found = [passage('a.md', 1), passage('b.md', 3), passage('c.md', 5)];

describe('资料库问答「不用这段」', () => {
  it('不用的段不交出去，交给管家的序号重新排', () => {
    const excluded = toggleExcluded(new Set(), passageKey(found[1]!));
    const kept = keptPassages(found, excluded);
    expect(kept.map((item) => item.path)).toEqual(['a.md', 'c.md']);
    const prompt = butlerPrompt('问', kept);
    expect(prompt).toContain('【1】a.md');
    expect(prompt).toContain('【2】c.md');
    expect(prompt).not.toContain('b.md');
  });

  it('再点一次撤销，那段回来', () => {
    const key = passageKey(found[1]!);
    const back = toggleExcluded(toggleExcluded(new Set(), key), key);
    expect(keptPassages(found, back)).toHaveLength(3);
  });

  it('全不用时两个出口都不能点', () => {
    const all = found.reduce<ReadonlySet<string>>(
      (set, item) => toggleExcluded(set, passageKey(item)),
      new Set(),
    );
    expect(exitsAllowed(found, all)).toBe(false);
    expect(exitsAllowed(found, new Set())).toBe(true);
  });

  it('重新问了就清掉：记的是另一次结果时不算数', () => {
    const first = { passages: found };
    const second = { passages: found };
    const marked = { ask: first, keys: new Set([passageKey(found[0]!)]) };
    expect(activeExclusions(marked, first).size).toBe(1);
    expect(activeExclusions(marked, second).size).toBe(0);
    expect(activeExclusions(marked, null).size).toBe(0);
  });
});

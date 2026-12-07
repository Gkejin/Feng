import { afterEach, describe, expect, it } from 'vitest';
import { canFindMore, nextLimit, resultHead, ASK_LIMIT } from './ask-paging';
import { clearLastAsk, lastAsk, rememberAsk } from './session';

describe('资料库问答的出处条数', () => {
  it('结果头写出这次找到几段和一次最多几段', () => {
    expect(resultHead(5, ASK_LIMIT)).toBe('找到 5 段（一次最多 5 段）');
    expect(resultHead(7, 10)).toBe('找到 7 段（一次最多 10 段）');
  });

  it('找满了上限、上限还不到 10 才给「再多找 5 段」', () => {
    expect(canFindMore(5, 5)).toBe(true);
    expect(canFindMore(4, 5)).toBe(false);
    expect(canFindMore(10, 10)).toBe(false);
    expect(nextLimit(5)).toBe(10);
    expect(nextLimit(10)).toBe(10);
  });
});

describe('资料库问答跳走后回来还在', () => {
  afterEach(() => clearLastAsk());

  it('存下的问句、结果、状态、上限重开能原样拿回，清空后没了', () => {
    const ask = {
      question: '怎么报销',
      passages: [],
      semantic: { state: 'off' as const },
      limit: 10,
    };
    rememberAsk(ask);
    expect(lastAsk()).toEqual(ask);
    clearLastAsk();
    expect(lastAsk()).toBeNull();
  });
});

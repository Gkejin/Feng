// 思考程度八档与「挑最接近的档」：自动不发、none 能关就关、关不掉取最低、一样近取低一档。
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THINKING_LEVEL,
  MODEL_THINKING_LEVELS,
  THINKING_LEVELS,
  closestThinkingLevel,
  normalizeEffort,
  normalizeThinkingLevel,
} from '../../packages/contracts/src/thinking-level.ts';

describe('思考程度八档', () => {
  it('八档齐全，默认自动', () => {
    expect(THINKING_LEVELS).toEqual([
      'auto',
      'none',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(DEFAULT_THINKING_LEVEL).toBe('auto');
  });

  it('旧自由文字认不出按自动，大小写和空串都收得住', () => {
    expect(normalizeThinkingLevel('认真')).toBe('auto');
    expect(normalizeThinkingLevel('')).toBe('auto');
    expect(normalizeThinkingLevel(undefined)).toBe('auto');
    expect(normalizeThinkingLevel('HIGH')).toBe('high');
    expect(normalizeEffort('')).toBe('');
    expect(normalizeEffort('xhigh')).toBe('xhigh');
    expect(normalizeEffort('随便')).toBe('auto');
  });

  it('只有 low/high 时选 medium 发 low（一样近取低一档）', () => {
    expect(closestThinkingLevel('medium', ['low', 'high'])).toBe('low');
  });

  it('选 max 而模型最高 high 时发 high', () => {
    expect(closestThinkingLevel('max', ['low', 'high'])).toBe('high');
  });

  it('none 而模型关不掉思考时取它最低的档', () => {
    expect(closestThinkingLevel('none', ['low', 'high'], { canDisableThinking: false })).toBe(
      'low',
    );
  });

  it('none 能关思考时发关思考', () => {
    expect(closestThinkingLevel('none', ['low', 'high'])).toBe('off');
  });

  it('自动不发任何思考参数', () => {
    expect(closestThinkingLevel('auto', ['low', 'high'])).toBeUndefined();
  });

  it('模型支持所选档就原样发，模型一档都不支持时不发', () => {
    expect(closestThinkingLevel('medium', MODEL_THINKING_LEVELS)).toBe('medium');
    expect(closestThinkingLevel('high', [])).toBeUndefined();
  });
});

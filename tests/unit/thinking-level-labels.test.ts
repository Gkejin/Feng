/**
 * 思考程度八档的名字（G7 契约）：每一档都有名字、互不相同，设置页下拉、分工规则的下拉都用契约这一份。
 */
import { describe, expect, it } from 'vitest';
import {
  normalizeThinkingLevel,
  PERMISSION_TIER_LABELS,
  PERMISSION_TIERS,
  THINKING_LEVEL_LABELS,
  THINKING_LEVELS,
} from '@feng/contracts';
import { OPTION_LABELS } from '../../apps/ui/src/components/SettingsForm';
import { thinkingLevelOptions } from '../../apps/ui/src/components/settings/ThinkingLevelRow';

describe('思考程度八档的名字', () => {
  it('八档都有中文名，不重名，不露英文原值', () => {
    expect(Object.keys(THINKING_LEVEL_LABELS).sort()).toEqual([...THINKING_LEVELS].sort());
    const names = THINKING_LEVELS.map((level) => THINKING_LEVEL_LABELS[level]);
    expect(new Set(names).size).toBe(THINKING_LEVELS.length);
    for (const name of names) {
      expect(name.trim()).not.toBe('');
      expect(name).not.toMatch(/[a-z]/iu);
    }
    expect(THINKING_LEVEL_LABELS.auto).toBe('自动');
    expect(THINKING_LEVEL_LABELS.none).toBe('不思考');
  });

  it('设置页下拉按八档先后列，名字取契约那一份', () => {
    expect(thinkingLevelOptions().map((option) => option.value)).toEqual([...THINKING_LEVELS]);
    expect(thinkingLevelOptions().map((option) => option.label)).toEqual(
      THINKING_LEVELS.map((level) => THINKING_LEVEL_LABELS[level]),
    );
    expect(OPTION_LABELS['feng.thinkingLevel']).toBe(THINKING_LEVEL_LABELS);
  });

  it('认不出的旧值按「自动」显示，和后端读法一样', () => {
    expect(normalizeThinkingLevel('很深')).toBe('auto');
    expect(normalizeThinkingLevel(' HIGH ')).toBe('high');
  });

  it('默认权限档下拉的三档名字也取契约那一份', () => {
    expect(OPTION_LABELS['security.defaultPermissionTier']).toBe(PERMISSION_TIER_LABELS);
    for (const tier of PERMISSION_TIERS) expect(PERMISSION_TIER_LABELS[tier]).not.toBe('');
  });
});

import { describe, expect, it } from 'vitest';
import {
  QUESTION_SKIP_SECONDS_SETTING_KEY,
  questionAnswers,
  questionDeadline,
  questionFieldsFrom,
  SETTING_DEFINITIONS,
} from '@feng/contracts';

/**
 * G8 问答卡契约：一张卡可含多题，每题有选项、推荐项、可多选和「其他回答」；
 * 没人答按设置静默跳过（驱动那边的计时见 o2-acp-approvals.test.ts）。
 */
const SCHEMA = {
  type: 'object',
  required: ['plan'],
  properties: {
    plan: {
      type: 'string',
      title: '用哪个方案',
      enum: ['a', 'b'],
      enumNames: ['方案甲', '方案乙'],
      'x-feng-descriptions': ['快', '稳'],
      'x-feng-recommended': 'b',
      'x-feng-other': true,
    },
    parts: {
      type: 'array',
      title: '改哪几块',
      items: { type: 'string', enum: ['x', 'y', 'z'], 'x-feng-recommended': ['x', 'z'] },
    },
  },
};

describe('问答卡', () => {
  it('推荐项：字段上写一个值或一组值都认，多选写在 items 上也认', () => {
    const fields = questionFieldsFrom(SCHEMA);
    expect(fields[0]?.options).toEqual([
      { value: 'a', label: '方案甲', description: '快' },
      { value: 'b', label: '方案乙', description: '稳', recommended: true },
    ]);
    expect(fields[0]?.allowOther).toBe(true);
    expect(fields[1]?.multiple).toBe(true);
    expect(fields[1]?.options?.filter((option) => option.recommended).map((o) => o.value)).toEqual([
      'x',
      'z',
    ]);
  });

  it('静默跳过：0 或认不出是一直等；秒数到点给时刻，最多一天', () => {
    expect(questionDeadline(1000, 0)).toBeNull();
    expect(questionDeadline(1000, 'x')).toBeNull();
    expect(questionDeadline(1000, 30)).toBe(31_000);
    expect(questionDeadline(0, 10 ** 9)).toBe(24 * 60 * 60 * 1000);
  });
});

describe('问答卡答案', () => {
  it('多题一起答：必答没答给原因；单选可写「其他」；多选交一组', () => {
    const fields = questionFieldsFrom(SCHEMA);
    expect(fields).toHaveLength(2);
    expect(questionAnswers(fields, {})).toEqual({ ok: false, reason: '「用哪个方案」还没答' });
    expect(questionAnswers(fields, { plan: '都不要，先停', parts: ['x', 'y'] })).toEqual({
      ok: true,
      content: { plan: '都不要，先停', parts: ['x', 'y'] },
    });
    expect(questionAnswers(fields, { plan: 'b', parts: ['w'] })).toEqual({
      ok: false,
      reason: '「改哪几块」只能从给的选项里挑',
    });
  });

  it('静默跳过的设置项登记了：默认 0 一直等，最多一天', () => {
    const definition = SETTING_DEFINITIONS.find(
      (item) => item.key === QUESTION_SKIP_SECONDS_SETTING_KEY,
    );
    expect(definition).toMatchObject({ kind: 'number', defaultValue: 0, min: 0, max: 86_400 });
  });
});

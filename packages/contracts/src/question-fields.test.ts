import { describe, expect, it } from 'vitest';
import { questionAnswers, questionFieldsFrom } from './question-fields';

const SCHEMA = {
  type: 'object',
  properties: {
    library: {
      type: 'string',
      title: '用哪个库',
      enum: ['dayjs', 'luxon'],
      enumNames: ['Day.js', 'Luxon'],
      'x-feng-descriptions': ['小', '全'],
      'x-feng-other': true,
    },
    features: { type: 'array', title: '要哪些', items: { type: 'string', enum: ['a', 'b'] } },
    count: { type: 'integer', title: '几个', default: 2 },
    sure: { type: 'boolean', title: '确定吗' },
    note: { type: 'string', description: '补一句' },
  },
  required: ['library', 'count'],
};

describe('成员提问的表单拆成几栏', () => {
  it('选项带名字和说明，多选、数字默认值、是非、文字都认', () => {
    const fields = questionFieldsFrom(SCHEMA);
    expect(fields.map((field) => [field.name, field.kind, field.required])).toEqual([
      ['library', 'choice', true],
      ['features', 'choice', false],
      ['count', 'integer', true],
      ['sure', 'boolean', false],
      ['note', 'text', false],
    ]);
    expect(fields[0]).toMatchObject({
      allowOther: true,
      options: [
        { value: 'dayjs', label: 'Day.js', description: '小' },
        { value: 'luxon', label: 'Luxon', description: '全' },
      ],
    });
    expect(fields[1]).toMatchObject({ multiple: true });
    expect(fields[2]).toMatchObject({ defaultValue: 2 });
    expect(fields[4]).toMatchObject({ title: 'note', description: '补一句' });
    expect(questionFieldsFrom(null)).toEqual([]);
  });
});

describe('你填的答案核一遍再交', () => {
  const fields = questionFieldsFrom(SCHEMA);

  it('照栏转好类型；没答的选答栏不交；选项外的在许自己写时照收', () => {
    expect(
      questionAnswers(fields, { library: '自己写的库', count: '3', features: ['a'], sure: false }),
    ).toEqual({
      ok: true,
      content: { library: '自己写的库', count: 3, features: ['a'], sure: false },
    });
  });

  it('必答没答、整数写成小数、多选挑了表外的，都给人话原因', () => {
    expect(questionAnswers(fields, { count: 1 })).toEqual({
      ok: false,
      reason: '「用哪个库」还没答',
    });
    expect(questionAnswers(fields, { library: 'dayjs', count: 1.5 })).toEqual({
      ok: false,
      reason: '「几个」要填整数',
    });
    expect(questionAnswers(fields, { library: 'dayjs', count: 1, features: ['z'] })).toEqual({
      ok: false,
      reason: '「要哪些」只能从给的选项里挑',
    });
    expect(questionAnswers(fields, { library: 'dayjs', count: 1, sure: '是' })).toEqual({
      ok: false,
      reason: '「确定吗」只能答是或否',
    });
  });
});

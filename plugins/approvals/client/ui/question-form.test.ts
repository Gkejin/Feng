import { describe, expect, it } from 'vitest';
import { questionFieldsFrom } from '@feng/contracts';
import { initialAnswers, OTHER, submittedAnswers } from './question-answers';

const fields = questionFieldsFrom({
  type: 'object',
  properties: {
    pick: { type: 'string', title: '选哪个', enum: ['a', 'b'], 'x-feng-other': true },
    many: {
      type: 'array',
      title: '要哪些',
      items: { type: 'string', enum: ['x', 'y'] },
      'x-feng-other': true,
    },
    size: { type: 'number', title: '多大', default: 3 },
  },
  required: ['pick'],
});

describe('签条上的问题表单', () => {
  it('起始值：有默认的照默认，多选从空的开始', () => {
    expect(initialAnswers(fields)).toEqual({ many: [], size: 3 });
  });

  it('选了「其他」就把自己写的那句交上去；没写就当没答', () => {
    const answers = initialAnswers(fields);
    const other = OTHER;
    expect(
      submittedAnswers(
        fields,
        { ...answers, pick: other, many: ['x', other] },
        { pick: ' 第三种 ', many: '还有 z' },
      ),
    ).toEqual({ pick: '第三种', many: ['x', '还有 z'], size: 3 });
    expect(submittedAnswers(fields, { pick: other, many: [other] }, {})).toEqual({ many: [] });
  });
});

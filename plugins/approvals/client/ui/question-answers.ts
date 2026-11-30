import type { QuestionField } from '@host';

/** 一栏的答案：选项值、自己写的一句、数字、是非，多选是一组。 */
export type AnswerValue = string | number | boolean | readonly string[];
export type Answers = Readonly<Record<string, AnswerValue>>;

/** 「其他」那一项在单选里的占位值（只在界面里用，不显示）；交答案时换成你写的那句。 */
export const OTHER = '\u0000other';

/** 多选的答案是一组选项值；Array.isArray 对只读数组收窄成 any[]，这里收窄成字符串数组。 */
function isList(value: AnswerValue): value is readonly string[] {
  return Array.isArray(value);
}

/** 每栏的起始值：成员给了默认的照默认，多选空着，其余留空等你填。 */
export function initialAnswers(fields: readonly QuestionField[]): Record<string, AnswerValue> {
  const answers: Record<string, AnswerValue> = {};
  for (const field of fields) {
    if (field.defaultValue !== undefined) answers[field.name] = field.defaultValue;
    else if (field.multiple === true) answers[field.name] = [];
  }
  return answers;
}

/** 签条上的答案 → 交给成员的：单选里选了「其他」的换成你写的那句。 */
export function submittedAnswers(
  fields: readonly QuestionField[],
  answers: Answers,
  others: Readonly<Record<string, string>>,
): Record<string, AnswerValue> {
  const result: Record<string, AnswerValue> = {};
  for (const field of fields) {
    const value = answers[field.name];
    if (value === undefined) continue;
    const other = (others[field.name] ?? '').trim();
    if (field.kind === 'choice' && field.multiple === true && isList(value)) {
      const picked = value.filter((item) => item !== OTHER);
      result[field.name] = value.includes(OTHER) && other !== '' ? [...picked, other] : picked;
    } else if (value === OTHER) {
      if (other !== '') result[field.name] = other;
    } else {
      result[field.name] = value;
    }
  }
  return result;
}

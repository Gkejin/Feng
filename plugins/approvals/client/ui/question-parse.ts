/**
 * 问答卡的几栏按外部数据收：审批插件推来的卡里 questionFields 逐字段兜底，类型不对按空值，
 * 一栏坏了只丢这一栏（没名字的栏交不回答案），不让整张卡画不出来。
 */
import { asDict, list, text, type QuestionField } from '@host';

type Option = NonNullable<QuestionField['options']>[number];

const KINDS: readonly QuestionField['kind'][] = ['text', 'number', 'integer', 'boolean', 'choice'];

function optionOf(value: unknown): Option | null {
  const record = asDict(value);
  const optionValue = text(record['value']);
  if (optionValue === '') return null;
  const description = text(record['description']);
  return {
    value: optionValue,
    label: text(record['label']) || optionValue,
    ...(description === '' ? {} : { description }),
    ...(record['recommended'] === true ? { recommended: true } : {}),
  };
}

function defaultOf(value: unknown): QuestionField['defaultValue'] | undefined {
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  return undefined;
}

function fieldOf(value: unknown): QuestionField | null {
  const record = asDict(value);
  const name = text(record['name']);
  if (name === '') return null;
  const rawKind = text(record['kind']);
  const kind = KINDS.includes(rawKind as QuestionField['kind'])
    ? (rawKind as QuestionField['kind'])
    : 'text';
  const description = text(record['description']);
  const options = list(record['options'])
    .map(optionOf)
    .filter((option): option is Option => option !== null);
  const fallback = defaultOf(record['defaultValue']);
  // 选择题一个选项都没有就没法选：当文字题收，至少能写一句。
  const choice = kind === 'choice' && options.length > 0;
  return {
    name,
    title: text(record['title']) || name,
    ...(description === '' ? {} : { description }),
    kind: kind === 'choice' && !choice ? 'text' : kind,
    ...(choice ? { options } : {}),
    ...(choice && record['multiple'] === true ? { multiple: true } : {}),
    ...(record['allowOther'] === true ? { allowOther: true } : {}),
    required: record['required'] === true,
    ...(fallback === undefined ? {} : { defaultValue: fallback }),
  };
}

/** 卡上的 questionFields → 画得出来的几栏；没有或一栏都认不出回空数组。 */
export function parseQuestionFields(value: unknown): QuestionField[] {
  const seen = new Set<string>();
  const fields: QuestionField[] = [];
  for (const item of list(value)) {
    const field = fieldOf(item);
    if (field === null || seen.has(field.name)) continue;
    seen.add(field.name);
    fields.push(field);
  }
  return fields;
}

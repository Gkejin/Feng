/**
 * 问答卡的纯逻辑：一次看一题的翻页文字、选项前的字母和按字母挑、推荐标、没答的是哪题、跳过倒计时。
 * 画在 QuestionCard.tsx，这里不碰界面，好单测。
 */
import { QUESTION_SKIPPED_REASON, questionAnswers } from '@feng/contracts';
import type { ApprovalCard, QuestionField } from '@host';
import { OTHER, submittedAnswers, type AnswerValue, type Answers } from './question-answers';

/** 选项前的大字母：A 到 Z，再多的选项不标字母（也就按不了字母键）。 */
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** 「其他回答」那一行的名字。 */
export const OTHER_LABEL = '其他回答';

/** 卡上画的一行选项：值、字、说明、推荐、前面的字母。 */
export interface ChoiceRow {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  readonly recommended: boolean;
  readonly letter: string;
  /** 「其他回答」那一行：选中后下面出一个框自己写。 */
  readonly other: boolean;
}

export function optionLetter(index: number): string {
  return index >= 0 && index < LETTERS.length ? (LETTERS[index] ?? '') : '';
}

/** 第几题的翻页文字；只有一题时不显示（回 null）。index 从 0 数。 */
export function pageLabel(index: number, total: number): string | null {
  if (total <= 1) return null;
  return `第 ${String(clampPage(index, total) + 1)} 项，共 ${String(total)} 项`;
}

/** 翻页不越界：0 到最后一题。 */
export function clampPage(index: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(total - 1, Math.max(0, Math.floor(index)));
}

/** 选择题、是非题要列成一块块选项；文字、数字题是一个输入框。 */
export function isChoiceLike(field: QuestionField): boolean {
  return field.kind === 'choice' || field.kind === 'boolean';
}

/** 是非题的两项照选择题画：值记成字面的 true / false，交的时候换回是非。 */
const BOOLEAN_ROWS = [
  { value: 'true', label: '是' },
  { value: 'false', label: '否' },
] as const;

/** 一题要画的几行选项，「其他回答」排最后（成员允许自己写时才有）。 */
export function choiceRows(field: QuestionField): readonly ChoiceRow[] {
  const base =
    field.kind === 'boolean'
      ? BOOLEAN_ROWS.map((row) => ({ ...row, recommended: false as boolean }))
      : (field.options ?? []).map((option) => ({
          value: option.value,
          label: option.label,
          ...(option.description === undefined ? {} : { description: option.description }),
          recommended: option.recommended === true,
        }));
  const rows: ChoiceRow[] = base.map((row, index) => ({
    ...row,
    letter: optionLetter(index),
    other: false,
  }));
  if (field.kind === 'choice' && field.allowOther === true) {
    rows.push({
      value: OTHER,
      label: OTHER_LABEL,
      recommended: false,
      letter: optionLetter(rows.length),
      other: true,
    });
  }
  return rows;
}

/** 这一行现在选上没有。 */
export function isPicked(
  field: QuestionField,
  value: AnswerValue | undefined,
  row: string,
): boolean {
  if (field.kind === 'boolean') return typeof value === 'boolean' && String(value) === row;
  return Array.isArray(value) ? value.includes(row) : value === row;
}

/** 点了（或按字母挑了）一行之后这一题的答案：单选、是非换成这一行，多选勾上或去掉。 */
export function pickRow(
  field: QuestionField,
  value: AnswerValue | undefined,
  row: string,
): AnswerValue {
  if (field.kind === 'boolean') return row === 'true';
  if (field.multiple !== true) return row;
  const current: string[] = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
  return current.includes(row) ? current.filter((item) => item !== row) : [...current, row];
}

/**
 * 按下的键是不是这一题某个选项的字母：认大小写，回那一行的下标；不是字母、或没有这么多项回 -1。
 * 带 Ctrl、Alt、Meta 的组合键不算（Alt+A 是全部发送）。
 */
export function rowForKey(
  key: string,
  rows: readonly ChoiceRow[],
  modifiers: { readonly ctrl?: boolean; readonly alt?: boolean; readonly meta?: boolean } = {},
): number {
  if (modifiers.ctrl === true || modifiers.alt === true || modifiers.meta === true) return -1;
  if (key.length !== 1) return -1;
  const letter = key.toUpperCase();
  if (!/^[A-Z]$/u.test(letter)) return -1;
  return rows.findIndex((row) => row.letter === letter);
}

/** 全部发送前核一遍：第一道没答完或填得不对的题，给它的下标和一句人话；都对回 null。 */
export function firstProblem(
  fields: readonly QuestionField[],
  answers: Answers,
  others: Readonly<Record<string, string>>,
): { readonly index: number; readonly message: string } | null {
  const filled = submittedAnswers(fields, answers, others);
  for (const [index, field] of fields.entries()) {
    const checked = questionAnswers([field], filled);
    if (checked.ok) continue;
    const where = fields.length > 1 ? `第 ${String(index + 1)} 项` : '';
    // 选了「其他回答」却没写：说清楚要写什么，别只说「还没答」。
    const pickedOther = isPicked(field, answers[field.name], OTHER);
    const reason =
      pickedOther && (others[field.name] ?? '').trim() === ''
        ? `「${field.title}」选了${OTHER_LABEL}，写上你的回答再发`
        : checked.reason;
    return { index, message: where === '' ? reason : `${where}：${reason}` };
  }
  return null;
}

/**
 * 到点静默跳过还剩多久：设置里是 0（卡上没有 skipAt）不显示，回 ''。
 * 不到两分钟按秒写，再多按分钟（往上取整）；到点了写「正在跳过」。
 */
export function skipText(skipAt: number | undefined, now: number): string {
  if (skipAt === undefined || !Number.isFinite(skipAt) || skipAt <= 0) return '';
  const left = Math.ceil((skipAt - now) / 1000);
  if (left <= 0) return '到点了，正在跳过';
  if (left < 120) return `还剩 ${String(left)} 秒，到点会跳过`;
  return `还剩 ${String(Math.ceil(left / 60))} 分钟，到点会跳过`;
}

/**
 * 只问一个是非、没写题目的问答卡（比如「要不要接着跑全部测试？」）：照签条画「同意」「不同意」，
 * 同意时把这一栏答成「是」交回；回这一栏。别的（几道题、选择题、要写字的）回 null，画问答卡。
 */
export function yesNoField(fields: readonly QuestionField[]): QuestionField | null {
  const only = fields.length === 1 ? fields[0] : undefined;
  return only?.kind === 'boolean' && only.title === only.name ? only : null;
}

/** 已经没人等的问答卡顶上那句：按设置跳过、成员不等了、成员退出、风重启。 */
export function questionSettledHead(
  card: Pick<ApprovalCard, 'status' | 'reason' | 'restarted'>,
): string {
  if (card.status === 'withdrawn') return '已取消 · 成员不等了';
  if (card.reason === QUESTION_SKIPPED_REASON) return `已跳过 · ${QUESTION_SKIPPED_REASON}`;
  return card.restarted === true ? '已失效 · 风重启过，没答上' : '已失效 · 成员退出了，没答上';
}

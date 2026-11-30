import type { ApprovalCard } from '@host';

/** 界面文字照规格；value 与后端 state.mjs 的 EDIT_OPTIONS 一一对应。 */
export const EDIT_CHOICES = [
  { value: '改路径', label: '换个路径' },
  { value: '改参数', label: '换个参数' },
  { value: '缩小到指定文件', label: '只动这几个文件' },
] as const;

export type EditChoice = (typeof EDIT_CHOICES)[number]['value'];

/** 三样理由缺一样就不渲染可提交状态；后端也会拒收缺字段的卡。 */
export function hasSubmissionFields(
  card: Pick<ApprovalCard, 'why' | 'ifNot' | 'alternative'>,
): boolean {
  return card.why.trim() !== '' && card.ifNot.trim() !== '' && card.alternative.trim() !== '';
}

export function splitPaths(value: string): string[] {
  return value
    .split(/[,，、\n]/)
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

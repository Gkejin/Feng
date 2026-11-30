/** 页头副行的让位规则：状态段整段不截；宽时成员名全列，窄时收成「甲（M5）等 2 人」。 */

export type SheetMetaTier = 'roomy' | 'compact';

/** 成员多时只留第一位全名，后面收成「等 N 人」；一位或没有就原样。 */
export function shortMembersLabel(labels: readonly string[]): string {
  if (labels.length <= 1) {
    return labels[0] ?? '';
  }
  return `${labels[0] ?? ''}等 ${labels.length} 人`;
}

/** 完整副行放得下就全列，放不下把成员名收短；话题的最后截断交给 CSS 省略号，状态段永不参与收缩。 */
export function sheetMetaTier(availableWidth: number, fullRowWidth: number): SheetMetaTier {
  return fullRowWidth <= availableWidth ? 'roomy' : 'compact';
}

/**
 * 右栏「审阅」的纯逻辑：三种范围怎么给、上一轮是哪几条、一行改动怎么念。
 * 「上一轮」就是右栏原来「改动文件」那份数据（工作副本插件记的撤回清单，ChangesSection 的 visibleChanges），
 * 只取最近那件活（同一个 taskId）写下的；更早的去撤回中心看。另两种走 git，工作区不是 git 仓库时不给。
 */
import {
  WORKSPACE_CHANGE_STATUS_TEXT,
  type WorkspaceChange,
  type WorktreeUndoItem,
} from '@feng/contracts';

export type ReviewScope = 'last' | 'uncommitted' | 'branch';

export const REVIEW_SCOPE_TEXT: Readonly<Record<ReviewScope, string>> = {
  last: '上一轮',
  uncommitted: '未提交',
  branch: '相对分支',
};

/** 这几种范围里现在给哪些：上一轮有改动才给；git 两种要工作区是 git 仓库（还没查清时先给，查清不是再收）。 */
export function reviewScopes(lastCount: number, git: boolean | null): ReviewScope[] {
  const scopes: ReviewScope[] = [];
  if (lastCount > 0) scopes.push('last');
  if (git !== false) scopes.push('uncommitted', 'branch');
  return scopes;
}

/** 选着的范围不在可给的里面时换成第一个；一个都没有回 null。 */
export function pickScope(
  current: ReviewScope,
  scopes: readonly ReviewScope[],
): ReviewScope | null {
  if (scopes.includes(current)) return current;
  return scopes[0] ?? null;
}

/**
 * 上一轮：visibleChanges 排好的（新的在前）里，和最新那条同一件活的那几条；其余算更早的。
 * 没记活号的旧记录各算一轮。
 */
export function latestRound(changes: readonly WorktreeUndoItem[]): {
  latest: WorktreeUndoItem[];
  earlier: number;
} {
  const first = changes[0];
  if (first === undefined) return { latest: [], earlier: 0 };
  const latest =
    first.taskId === '' ? [first] : changes.filter((item) => item.taskId === first.taskId);
  return { latest, earlier: changes.length - latest.length };
}

/** git 改动一行读屏念什么：路径、怎么变的、加减几行。 */
export function changeName(change: WorkspaceChange): string {
  const parts = [change.path, WORKSPACE_CHANGE_STATUS_TEXT[change.status]];
  if (change.binary) parts.push('二进制');
  else if (change.added !== null || change.removed !== null) {
    parts.push(`加 ${String(change.added ?? 0)} 行，删 ${String(change.removed ?? 0)} 行`);
  }
  return parts.join('，');
}

/** 「还有 N 个文件」那句。 */
export function moreChangesText(more: number): string {
  return `还有 ${String(more)} 个文件没列出，在终端里用 git 看全`;
}

/** 列表空时那句：按范围说。 */
export function emptyChangesText(scope: ReviewScope, base: string): string {
  if (scope === 'uncommitted') return '没有未提交的改动';
  if (scope === 'branch') return base === '' ? '没有可比的分支' : `和 ${base} 比没有改动`;
  return '这段对话还没有成员改过的文件';
}

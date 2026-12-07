/**
 * 右栏「改动文件」点了某一行，撤回中心打开后怎么把那一条摆到眼前：
 * 看得见就定位；被当前筛选筛掉就换成它那个任务、其余筛选清掉再定位；
 * 列表里没有（后端一页只推最近 200 条）就在列表上方说一句；列表还没读到先等。
 */

export interface UndoFilters {
  readonly task: string;
  readonly member: string;
  /** datetime-local 的值，空串是不限。 */
  readonly from: string;
  readonly to: string;
}

export const EMPTY_FILTERS: UndoFilters = { task: '', member: '', from: '', to: '' };

export const NOT_IN_RECENT = '这处改动不在最近 200 条里';

export interface FilterableUndo {
  readonly id: string;
  readonly taskId: string;
  readonly memberId: string;
  readonly createdAt: number;
}

/** 一条改动在这组筛选下看不看得见：跟撤回中心列表的筛法一致。 */
export function matchesFilters(item: FilterableUndo, filters: UndoFilters): boolean {
  const from = filters.from === '' ? 0 : new Date(filters.from).getTime();
  const to = filters.to === '' ? Number.POSITIVE_INFINITY : new Date(filters.to).getTime();
  return (
    (filters.task === '' || item.taskId === filters.task) &&
    (filters.member === '' || item.memberId === filters.member) &&
    item.createdAt >= from &&
    item.createdAt <= to
  );
}

export type UndoFocusPlan =
  | { readonly kind: 'wait' }
  | { readonly kind: 'locate' }
  | { readonly kind: 'refilter'; readonly filters: UndoFilters }
  | { readonly kind: 'missing' };

export function undoFocusPlan(
  id: string,
  items: readonly FilterableUndo[],
  filters: UndoFilters,
  loaded: boolean,
): UndoFocusPlan {
  const item = items.find((entry) => entry.id === id);
  if (item === undefined)
    return loaded && items.length > 0 ? { kind: 'missing' } : { kind: 'wait' };
  if (matchesFilters(item, filters)) return { kind: 'locate' };
  return { kind: 'refilter', filters: { ...EMPTY_FILTERS, task: item.taskId } };
}

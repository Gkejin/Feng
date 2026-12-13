/**
 * 随手记整页的纯函数：状态名、时间显示、来源一行、勾选的增减、批量操作的可选项。
 * 不碰界面，单测直接引。
 */
import type { MemoEntry, MemoStatus, ProjectChoices } from './api';

export const STATUS_LABELS: Readonly<Record<MemoStatus, string>> = {
  pending: '待处理',
  dispatched: '已派活',
  archived: '已归档',
  trashed: '回收站',
};

/** 筛选页签的先后：回收站放最后。 */
export const STATUS_TABS: readonly MemoStatus[] = ['pending', 'dispatched', 'archived', 'trashed'];

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * 时间一行：今天的只写几点几分，今年的写月日，往年的带年份。
 * 汉字和数字之间留半角空格（界面文案规矩）。
 */
export function timeText(at: number, now: number = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return '';
  const date = new Date(at);
  const today = new Date(now);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.toDateString() === today.toDateString()) return `今天 ${clock}`;
  const yesterday = new Date(now - 24 * 60 * 60 * 1000);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${clock}`;
  const monthDay = `${String(date.getMonth() + 1)} 月 ${String(date.getDate())} 日`;
  if (date.getFullYear() === today.getFullYear()) return `${monthDay} ${clock}`;
  return `${String(date.getFullYear())} 年 ${monthDay}`;
}

/** 来源一行：「程序名 · 窗口标题」，缺哪样省哪样；都没有回空串。 */
export function sourceText(entry: Pick<MemoEntry, 'source'>): string {
  const source = entry.source;
  if (source === null) return '';
  return [source.app, source.title].filter((part) => part !== '').join(' · ');
}

/** 勾一条或取消一条。 */
export function toggled(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** 列表换了（筛选、刷新）以后，只留还在列表里的勾选。 */
export function keepVisible(
  selected: ReadonlySet<string>,
  entries: readonly MemoEntry[],
): Set<string> {
  const visible = new Set(entries.map((entry) => entry.id));
  return new Set([...selected].filter((id) => visible.has(id)));
}

/** 全选按钮：当前列表全勾上了就全取消，否则全勾上。 */
export function toggledAll(
  selected: ReadonlySet<string>,
  entries: readonly MemoEntry[],
): Set<string> {
  const allOn = entries.length > 0 && entries.every((entry) => selected.has(entry.id));
  return allOn ? new Set() : new Set(entries.map((entry) => entry.id));
}

/** 按勾选顺序取条目：汇总编号照列表上的先后排。 */
export function selectedInOrder(
  entries: readonly MemoEntry[],
  selected: ReadonlySet<string>,
): string[] {
  return entries.filter((entry) => selected.has(entry.id)).map((entry) => entry.id);
}

export type BulkAction = 'summary' | 'task' | 'archive' | 'restore' | 'trash' | 'purge';

/** 某个页签下批量操作条给哪几样：回收站里只能还原、彻底删除；别的页签汇总、转任务、归档、移入回收站。 */
export function bulkActionsOf(status: MemoStatus): readonly BulkAction[] {
  switch (status) {
    case 'trashed':
      return ['restore', 'purge'];
    case 'archived':
      return ['summary', 'task', 'restore', 'trash'];
    default:
      return ['summary', 'task', 'archive', 'trash'];
  }
}

/** 单条行尾操作：回收站里的还原；已归档的放回待处理；其余可归档。 */
export function rowStatusAction(status: MemoStatus): {
  readonly label: string;
  readonly to: MemoStatus;
} {
  if (status === 'trashed') return { label: '还原', to: 'pending' };
  if (status === 'archived' || status === 'dispatched')
    return { label: '放回待处理', to: 'pending' };
  return { label: '归档', to: 'archived' };
}

/** 项目下拉的候选：登记的在前、历史标签在后，去重；没有项目工作台时只剩历史标签。 */
export function projectOptions(choices: ProjectChoices): readonly string[] {
  const names: string[] = [];
  for (const name of [...choices.registry, ...choices.history]) {
    if (name !== '' && !names.includes(name)) names.push(name);
  }
  return names;
}

/** 汇总去掉了几样东西的那句提示；什么都没去掉回空串。 */
export function removedText(removed: Readonly<Record<string, number>>): string {
  const parts: string[] = [];
  const add = (key: string, label: string): void => {
    const value = removed[key];
    if (typeof value === 'number' && value > 0) parts.push(`${label} ${String(value)} 处`);
  };
  add('images', '截图');
  add('paths', '本机路径');
  add('titles', '窗口标题');
  add('emails', '邮箱');
  add('secrets', '密钥');
  return parts.length === 0 ? '' : `已去掉${parts.join('、')}`;
}

/** 正文太长时列表里只露前几行，点开编辑看全文。 */
export const PREVIEW_MAX_CHARS = 280;

export function previewOf(text: string): { readonly text: string; readonly clipped: boolean } {
  const chars = [...text];
  if (chars.length <= PREVIEW_MAX_CHARS) return { text, clipped: false };
  return { text: `${chars.slice(0, PREVIEW_MAX_CHARS).join('')}…`, clipped: true };
}

/** 空状态那句：按页签和有没有在筛选说不同的话。 */
export function emptyText(status: MemoStatus, filtering: boolean): string {
  if (filtering) return '没有符合筛选的随手记，换个关键词或清掉项目筛选';
  switch (status) {
    case 'pending':
      return '还没有待处理的随手记。在任何软件里按随手记快捷键，或在上面直接写一条';
    case 'dispatched':
      return '还没有派出去的随手记。勾选几条转成任务草稿后，会出现在这里';
    case 'archived':
      return '还没有归档的随手记';
    default:
      return '回收站是空的';
  }
}

/**
 * 随手记的共用标识：状态名、命令名、长度上限、目录名、缩略图怎么起名。
 * 外壳（速记小框）、插件后端、整页界面都从这里取，不各写一份（复审 12-15 第六节：
 * 长度上限曾一边按 UTF-16 码元算、一边按字算，对不上）。事件名在 index.ts 的
 * QUICK_MEMO_COMMAND_EVENT / QUICK_MEMO_STATE_EVENT。
 */

/** 条目的四种状态：待处理、已派活、已归档、回收站。 */
export const QUICK_MEMO_STATUSES = ['pending', 'dispatched', 'archived', 'trashed'] as const;
export type QuickMemoStatus = (typeof QUICK_MEMO_STATUSES)[number];

/** quick-memo/command 里的 op：插件后端认的全部命令。 */
export const QUICK_MEMO_OPS = Object.freeze({
  list: 'memo.list',
  add: 'memo.add',
  update: 'memo.update',
  setStatus: 'memo.setStatus',
  purge: 'memo.purge',
  asset: 'memo.asset',
  projects: 'memo.projects',
  summary: 'memo.summary',
  taskDraft: 'memo.taskDraft',
} as const);
export type QuickMemoOp = (typeof QUICK_MEMO_OPS)[keyof typeof QUICK_MEMO_OPS];
export const QUICK_MEMO_OP_LIST: readonly QuickMemoOp[] = Object.freeze(
  Object.values(QUICK_MEMO_OPS),
);

/** 会改动条目列表的命令：别处做成了，整页要重新读一遍。 */
export const QUICK_MEMO_CHANGING_OPS: readonly QuickMemoOp[] = Object.freeze([
  QUICK_MEMO_OPS.add,
  QUICK_MEMO_OPS.update,
  QUICK_MEMO_OPS.setStatus,
  QUICK_MEMO_OPS.purge,
  QUICK_MEMO_OPS.taskDraft,
]);

/** 一条正文最多多少字：按字（码点）算，一个表情、一个生僻字都算一个。 */
export const QUICK_MEMO_MAX_TEXT_LENGTH = 20_000;
/** 一条最多带几张图。 */
export const QUICK_MEMO_MAX_ATTACHMENTS = 6;

/** 正文有几个字：外壳、插件、整页都用它数，免得一边按 UTF-16 码元、一边按字。 */
export function quickMemoTextLength(text: string): number {
  return [...text].length;
}

/** 插件数据目录下放随手记的文件夹，和它下面放截图的那层。 */
export const QUICK_MEMO_DIR = '随手记';
export const QUICK_MEMO_ATTACHMENT_DIR = '附件';

/** 缩略图文件名：原图名（或整条路径）去掉扩展名接「-thumb.png」，和原图放在同一层。 */
export function quickMemoThumbnailName(name: string): string {
  return `${name.replace(/\.[A-Za-z0-9]+$/u, '')}-thumb.png`;
}

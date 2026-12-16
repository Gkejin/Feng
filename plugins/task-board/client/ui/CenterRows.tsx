import { useState, type ReactNode } from 'react';
import { FoldToggle } from '@host';
import type { CenterTaskItem } from './session';
import { displayTitle, PREVIEW_COUNT, type MetaLine, type SectionKey } from './center-view';

/** 各组共用的行工具：现在几点、哪件展开着、点开收起、展开后画什么、挪了组的那件标什么。 */
export interface RowKit {
  readonly now: number;
  readonly openId: string;
  readonly toggle: (task: CenterTaskItem, section: SectionKey, index: number) => void;
  /** 行里那句（排队原因、卡在哪）已经算好，展开后第一句接着用。 */
  readonly detail: (task: CenterTaskItem, rowText: string) => ReactNode;
  readonly tagOf: (taskId: string) => string;
}

export function SectionHead({
  title,
  count,
  tone = '',
  note = '',
}: {
  readonly title: string;
  readonly count: number;
  /** hot：等你处理有事；warn：卡住。只有组名换色，行不换。 */
  readonly tone?: '' | 'hot' | 'warn';
  readonly note?: string;
}) {
  return (
    <h3 className={tone === '' ? 'tc-head' : `tc-head is-${tone}`}>
      <span className="tc-head-name">{title}</span>
      {note !== '' && <span className="tc-head-note">{note}</span>}
      <span className="tc-count">{count}</span>
    </h3>
  );
}

/** 任务中心里的一件：点一下原地展开，再点收起；一次只开一件。 */
export function TaskRow({
  task,
  section,
  index,
  meta,
  kit,
  go = false,
}: {
  readonly task: CenterTaskItem;
  readonly section: SectionKey;
  readonly index: number;
  readonly meta: MetaLine;
  readonly kit: RowKit;
  /** 等你处理那组：行尾标「去处理」。 */
  readonly go?: boolean;
}) {
  const open = kit.openId === task.id;
  const title = displayTitle(task);
  const tag = kit.tagOf(task.id);
  return (
    <li className="tc-item" data-task-id={task.id}>
      <button
        type="button"
        className={go ? 'tc-row has-go' : 'tc-row'}
        aria-expanded={open}
        onClick={() => kit.toggle(task, section, index)}
      >
        <span className="tc-row-title" title={title}>
          {tag !== '' && <span className="tc-tag">{tag}</span>}
          {title}
        </span>
        {meta.text !== '' && (
          <span className={meta.warn ? 'tc-row-meta is-warn' : 'tc-row-meta'}>{meta.text}</span>
        )}
        {go && <span className="tc-go">去处理</span>}
      </button>
      {open && kit.detail(task, meta.text)}
    </li>
  );
}

/** 不在任务中心里的一行（审批、计划、决策、旧派活记录、在回话的对话）：点了去它那里。 */
export function PlainRow({
  title,
  meta,
  go = false,
  onClick,
}: {
  readonly title: string;
  readonly meta: string;
  readonly go?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <li className="tc-item">
      <button type="button" className={go ? 'tc-row has-go' : 'tc-row'} onClick={onClick}>
        <span className="tc-row-title" title={title}>
          {title}
        </span>
        {meta !== '' && <span className="tc-row-meta">{meta}</span>}
        {go && <span className="tc-go">去处理</span>}
      </button>
    </li>
  );
}

/**
 * 先露 PREVIEW_COUNT 件，其余「还有 N 件」原地展开。
 * keep 是必须露出来的那一件的位置（展开着的、刚发的），没有给 -1。
 */
export function Preview({
  rows,
  keep,
}: {
  readonly rows: readonly ReactNode[];
  readonly keep: number;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? rows.length : Math.max(Math.min(rows.length, PREVIEW_COUNT), keep + 1);
  return (
    <>
      <ul className="tc-list">{rows.slice(0, shown)}</ul>
      {rows.length > PREVIEW_COUNT && (shown < rows.length || all) && (
        <FoldToggle
          className="tc-more"
          open={all}
          onToggle={() => setAll(!all)}
          label={all ? '收起' : '其余'}
          count={all ? undefined : rows.length - shown}
          unit="件"
        />
      )}
    </>
  );
}

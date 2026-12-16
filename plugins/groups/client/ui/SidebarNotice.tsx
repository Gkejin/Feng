/**
 * 左栏动作的提示：归档、恢复、永久删除、出错。进窗口底部的提示栈，不夹在列表中间；
 * 归档带「撤销」，出错带「重试」，都能关上。成员暂停后恢复的那句不自动消失，单独一条。
 */
import type { ReactNode } from 'react';
import { NoticeBar, NoticeFrame } from '@host';

export type SidebarNoticeState =
  | {
      readonly kind: 'archived';
      readonly text: string;
      readonly undoIds: readonly string[];
      /** 归档时中栏正看着、被换走的那条；撤销后跳回它，没有是空串。 */
      readonly reopenId: string;
    }
  | { readonly kind: 'done'; readonly text: string }
  | { readonly kind: 'resumed'; readonly text: string }
  | { readonly kind: 'error'; readonly text: string; readonly retry: () => void }
  | null;

/** 正文里的「N 分钟」「N 个」「N 条」整体不拆行：包进一个不换行元素，中文字之间也不断。 */
const NOTICE_KEEP = /(\d+\s*(?:分钟|条|个))/g;

function renderNoticeText(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(NOTICE_KEEP)) {
    const at = match.index;
    if (at > last) parts.push(text.slice(last, at));
    parts.push(
      <span className="notice-bar-keep" key={'keep-' + String(index)}>
        {match[0]}
      </span>,
    );
    index += 1;
    last = at + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function SidebarNotice({
  notice,
  onClose,
  onUndo,
}: {
  readonly notice: SidebarNoticeState;
  readonly onClose: () => void;
  readonly onUndo: (undoIds: readonly string[], reopenId: string) => void;
}) {
  if (notice === null) return null;
  if (notice.kind === 'resumed') {
    return (
      <NoticeBar
        className="member-resume-notice"
        text={notice.text}
        role="status"
        onClose={onClose}
      />
    );
  }
  return (
    <NoticeFrame
      className="app-notice side-undo-notice"
      role={notice.kind === 'error' ? 'alert' : 'status'}
    >
      <span className="app-notice-text">{renderNoticeText(notice.text)}</span>
      {notice.kind === 'archived' ? (
        <button
          type="button"
          className="link-btn"
          onClick={() => onUndo(notice.undoIds, notice.reopenId)}
        >
          撤销
        </button>
      ) : notice.kind === 'error' ? (
        <button type="button" className="link-btn" onClick={notice.retry}>
          重试
        </button>
      ) : null}
      <button type="button" className="link-btn app-notice-close" onClick={onClose}>
        关上
      </button>
    </NoticeFrame>
  );
}

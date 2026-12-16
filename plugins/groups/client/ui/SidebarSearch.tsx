/**
 * 左栏搜索结果（走查 69）：「会话」按标题（含老小组名）找到的，「消息」是正文命中：
 * 命中句带前后文、命中词加粗（后端给的位置），下面一行写在哪个会话、第几条、是不是已归档；点了跳到那条消息。
 */
import type { ReactNode } from 'react';
import type { MessageMatch, SessionView } from '@host';
import { hitParts, hitWhere, splitByNeedle, type HitPart } from './search-hits';

function renderParts(parts: readonly HitPart[]): ReactNode {
  return parts.map((part, index) =>
    part.hit ? (
      <strong className="hit" key={index}>
        {part.text}
      </strong>
    ) : (
      <span key={index}>{part.text}</span>
    ),
  );
}

export interface SidebarSearchProps {
  readonly needle: string;
  /** 还在等后端回结果：先说在找，不说没找到。 */
  readonly pending: boolean;
  /** 没搜成的原因；空串是没出错。 */
  readonly error: string;
  readonly onRetry: () => void;
  readonly sessions: readonly SessionView[];
  readonly hits: readonly MessageMatch[];
  readonly titleOf: (sessionId: string) => string;
  readonly onOpenSession: (sessionId: string) => void;
  /** 跳到命中的那条消息。 */
  readonly onOpenHit: (hit: MessageMatch) => void;
}

export function SidebarSearch({
  needle,
  pending,
  error,
  onRetry,
  sessions,
  hits,
  titleOf,
  onOpenSession,
  onOpenHit,
}: SidebarSearchProps) {
  if (error !== '') {
    return (
      <div className="side-empty" role="alert">
        没能搜索：{error}
        <button type="button" className="link-btn" onClick={onRetry}>
          重试
        </button>
      </div>
    );
  }
  if (sessions.length === 0 && hits.length === 0) {
    return (
      <p className="side-empty" role="status">
        {pending ? `正在找「${needle}」…` : `没找到含「${needle}」的会话或消息，换个词试试`}
      </p>
    );
  }
  return (
    <>
      {sessions.length > 0 && (
        <>
          <div className="side-sec">
            <span>会话</span>
          </div>
          <ul className="session-list" aria-label="会话的搜索结果">
            {sessions.map((session) => (
              <li key={session.id}>
                <button
                  type="button"
                  className="session-item search-match"
                  onClick={() => onOpenSession(session.id)}
                >
                  <span className="session-title">
                    {renderParts(splitByNeedle(session.title, needle))}
                  </span>
                  {session.archived || session.deletedAt !== undefined ? (
                    <span className="session-status">已归档</span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {hits.length > 0 && (
        <>
          <div className="side-sec">
            <span>消息</span>
          </div>
          <ul className="session-list" aria-label="消息的搜索结果">
            {hits.map((hit) => (
              <li key={hit.messageId}>
                <button
                  type="button"
                  className="session-item search-match message-match"
                  data-archived={hit.archived === true ? 'true' : undefined}
                  onClick={() => onOpenHit(hit)}
                >
                  <span className="message-match-text">{renderParts(hitParts(hit, needle))}</span>
                  <span className="message-match-where">{hitWhere(hit, titleOf)}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

/**
 * 派出会话一组（走查 95、30）：风或别的成员派出去执行的子会话，和你亲自聊的主会话分开。
 * 折叠行「派出会话 · N 个」；展开后先是一排执行者头像，点一个只看这位执行的，再点取消；
 * 每条谁派的、属于哪个主会话写在悬停提示里（行里不塞小字）。一条派出会话都没有就整组不出。
 */
import type { ReactNode } from 'react';
import { FoldToggle, MemberAvatar, type SessionView } from '@host';
import type { RowMember } from './SessionRow';

export interface DispatchedSectionProps {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly total: number;
  readonly sessions: readonly SessionView[];
  readonly executors: readonly RowMember[];
  /** 正按谁筛；空串是不筛。 */
  readonly filter: string;
  readonly onFilter: (memberId: string) => void;
  readonly renderRow: (session: SessionView) => ReactNode;
}

export function DispatchedSection({
  open,
  onToggle,
  total,
  sessions,
  executors,
  filter,
  onFilter,
  renderRow,
}: DispatchedSectionProps) {
  if (total === 0) return null;
  const filtered = executors.find((member) => member.id === filter);
  return (
    <section className="side-group" aria-label="派出会话">
      <FoldToggle
        className="side-fold"
        open={open}
        onToggle={onToggle}
        label="派出会话"
        count={total}
        aria-controls="side-dispatched"
      />
      {open && (
        <div id="side-dispatched">
          {executors.length > 1 && (
            <div className="executor-filter" role="group" aria-label="按执行者筛">
              {executors.map((member) => {
                const pressed = member.id === filter;
                return (
                  <button
                    key={member.id}
                    type="button"
                    className="executor-chip"
                    data-member-id={member.id}
                    aria-pressed={pressed}
                    aria-label={
                      pressed ? `不再只看 ${member.label}` : `只看 ${member.label} 执行的`
                    }
                    onClick={() => onFilter(pressed ? '' : member.id)}
                  >
                    <MemberAvatar
                      memberId={member.id}
                      label={member.label}
                      color={member.color}
                      className="seal session-avatar"
                    />
                  </button>
                );
              })}
            </div>
          )}
          <ul
            className="session-list"
            aria-label={
              filtered === undefined ? '派出会话' : `派出会话：只看 ${filtered.label} 执行的`
            }
          >
            {sessions.map(renderRow)}
          </ul>
        </div>
      )}
    </section>
  );
}

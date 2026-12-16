/**
 * 定时任务列表的一行（走查 80）：状态点、做什么（点开看历次结果）、几点、派给谁的头像、
 * 「立即跑一次」、启用开关、更多（改、删除）。下一次什么时候、补不补做、历次结果都在点开的那块里。
 */
import { useRef, useState, type KeyboardEvent } from 'react';
import { SCHEDULE_CATCH_UP_LABELS } from '@feng/contracts';
import { FoldToggle, Icon, MemberAvatar, Popover, REGISTRY_MEMBERS } from '@host';
import { RunHistory } from './RunHistory';
import type { ScheduleItem } from './schedule-data';
import { rowView } from './schedule-row';
import { StatusMark } from './StatusMark';
import type { RowNote } from './use-schedules';

/** 菜单里上下键换项，和画布列表的更多菜单一样。 */
function moveFocus(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'ArrowDown' ? at + 1 : at - 1;
  items[(next + items.length) % items.length]?.focus();
}

export function ScheduleRow({
  item,
  now,
  busy,
  note,
  onRunNow,
  onToggle,
  onEdit,
  onDelete,
  onOpenSession,
  onDismissNote,
}: {
  readonly item: ScheduleItem;
  readonly now: number;
  /** 正在等结果的那条命令的 key；有命令在等时这一行的按钮先不让点。 */
  readonly busy: string;
  readonly note: RowNote | null;
  readonly onRunNow: () => void;
  readonly onToggle: () => void;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
  readonly onOpenSession: (sessionId: string) => boolean;
  /** 收起写在这一条下面的那句（没跑成的原因、「已继续但这次没跑」）。 */
  readonly onDismissNote: () => void;
}) {
  const view = rowView(item, now);
  const [open, setOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const detailId = `schedule-detail-${item.id}`;
  const locked = busy !== '';
  const running = busy === `run:${item.id}`;
  const toggling = busy === `toggle:${item.id}`;
  const member = REGISTRY_MEMBERS.find((entry) => entry.id === item.memberId);
  return (
    <li className={'schedule-row' + (item.paused ? ' is-paused' : '')} data-schedule-id={item.id}>
      <div className="schedule-row-line">
        <StatusMark kind={view.status.kind} label={view.status.label} />
        <FoldToggle
          className="schedule-title"
          open={open}
          aria-controls={detailId}
          {...(view.titleHint === view.title || view.titleHint === ''
            ? {}
            : { title: view.titleHint })}
          label={view.title}
          onToggle={() => setOpen(!open)}
        />
        <span className="schedule-when-text" title={view.whenRaw === '' ? undefined : view.whenRaw}>
          {view.when}
        </span>
        <span className="schedule-member" title={`派给${view.memberName}`}>
          <MemberAvatar
            memberId={item.memberId}
            label={view.memberName}
            {...(member === undefined ? {} : { color: member.color })}
          />
          <span className="schedule-visually-hidden">派给{view.memberName}</span>
        </span>
        <button
          type="button"
          className="btn schedule-run-now"
          aria-label={`立即跑一次「${view.title}」`}
          aria-busy={running || undefined}
          disabled={locked}
          onClick={onRunNow}
        >
          <Icon name="play" />
          <span className="schedule-run-now-text">{running ? '正在派…' : '立即跑一次'}</span>
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={!item.paused}
          aria-label={`启用定时任务「${view.title}」`}
          aria-busy={toggling || undefined}
          title={item.paused ? '已暂停，打开就继续，并当场跑一次' : '到点会跑，关掉就暂停'}
          className={'settings-switch schedule-switch' + (item.paused ? '' : ' is-on')}
          disabled={locked}
          onClick={onToggle}
        >
          <span className="settings-switch-thumb" />
        </button>
        <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
          <Popover.Trigger asChild>
            <button
              ref={moreRef}
              type="button"
              className="icon-btn"
              aria-label={`「${view.title}」的更多操作`}
              aria-haspopup="menu"
              title="更多操作"
              disabled={locked}
            >
              <Icon name="dots" />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              className="popover path-menu"
              role="menu"
              aria-label={`「${view.title}」`}
              side="bottom"
              align="end"
              sideOffset={4}
              collisionPadding={16}
              onKeyDown={moveFocus}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                moreRef.current?.focus();
              }}
            >
              <button
                type="button"
                role="menuitem"
                className="path-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  onEdit();
                }}
              >
                改…
              </button>
              <button
                type="button"
                role="menuitem"
                className="path-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  onDelete();
                }}
              >
                删除…
              </button>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
      {note === null ? null : (
        <div className="schedule-row-note-line">
          <p
            className={
              note.tone === 'error' ? 'field-error schedule-row-note' : 'schedule-row-note'
            }
            role={note.tone === 'error' ? 'alert' : 'status'}
            data-testid="schedule-row-problem"
          >
            {note.text}
          </p>
          <button
            type="button"
            className="icon-btn"
            aria-label="收起这句"
            title="收起这句"
            onClick={onDismissNote}
          >
            <Icon name="x" />
          </button>
        </div>
      )}
      {open ? (
        <div className="schedule-detail" id={detailId}>
          <dl className="schedule-facts">
            {item.name !== '' && item.text.trim() !== '' ? (
              <>
                <dt>到点做什么</dt>
                <dd className="schedule-full-text">{item.text}</dd>
              </>
            ) : null}
            <dt>下一次</dt>
            <dd>{view.next}</dd>
            <dt>补跑</dt>
            <dd>{SCHEDULE_CATCH_UP_LABELS[item.catchUp]}</dd>
          </dl>
          <RunHistory runs={item.runs} now={now} onOpenSession={onOpenSession} />
        </div>
      ) : null}
    </li>
  );
}

/**
 * S25 活动通知：等你回复 / 新回复 / 进展三栏，一键跳到那条消息，标看过可撤回。
 * 入口在 app.status，件数只在浮层里写；有等你回复时圆点用强调色。
 */
import {
  activityState,
  markRead,
  undoRead,
  useActivityItems,
  useActivityOpenRequest,
  useActivityUndo,
  type ActivityItem,
} from '../../host/kit/activity-store';
import { memberDisplayName, Popover, useMemberLook, useService, WORKSPACE } from '@host';
import { useEffect, useMemo, useState } from 'react';
import { memberSeal } from '../status/member-seal';
import { firstTab, jumpsOnKey } from './inbox-view';

const TABS = [
  { kind: 'waiting_reply' as const, label: '等你回复' },
  { kind: 'new_reply' as const, label: '新回复' },
  { kind: 'progress' as const, label: '进展' },
];

/** 一小时内写几分钟前；同一天写几点几分，跨天再带上日期。 */
function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return '刚才';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' 分钟前';
  const date = new Date(at);
  const time =
    String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
  return date.toDateString() === new Date(now).toDateString()
    ? time
    : `${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}

/** 每栏空着时说清什么时候会有内容。 */
const EMPTY: Record<(typeof TABS)[number]['kind'], string> = {
  waiting_reply: '没有等你回复的事。成员问你问题时会出现在这里',
  new_reply: '没有新回复。成员发出新消息后会出现在这里',
  progress: '没有新的进展。成员做完或停下手头的事时会出现在这里',
};

function subtitle(item: ActivityItem): string {
  if (item.kind === 'progress')
    return item.reason === 'stopped' ? '停下了：' + item.message : '做完了：' + item.message;
  return item.message;
}

export function ActivityInbox({ onJump }: { readonly onJump: (item: ActivityItem) => void }) {
  const items = useActivityItems();
  const undo = useActivityUndo();
  const look = useMemberLook(useService(WORKSPACE));
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'waiting_reply' | 'new_reply' | 'progress'>('waiting_reply');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(tick);
  }, []);

  // 命令面板的「通知」也是入口：数一涨就开浮层，和点按钮走同一条开法。
  const openRequest = useActivityOpenRequest();
  useEffect(() => {
    if (openRequest > 0) {
      // 和点按钮打开一样落在第一个有条目的页签；取当下的条目，条目再变不重切页签。
      setTab(firstTab(activityState().items));
      setOpen(true);
    }
  }, [openRequest]);

  const visible = useMemo(() => items.filter((item) => !item.read), [items]);
  const dots = visible.length > 0;
  const waiting = visible.some((item) => item.kind === 'waiting_reply');
  const current = items.filter((item) => item.kind === tab && !item.read);
  const inTab = TABS.findIndex((entry) => entry.kind === tab);

  function changeTab(step: number): void {
    const next = (inTab + step + TABS.length) % TABS.length;
    setTab(TABS[next]?.kind ?? 'waiting_reply');
  }

  function onOpenChange(next: boolean): void {
    setOpen(next);
    if (next) {
      // 规格：打开时落在第一个有条目的页签，别停在上次看的空栏；命令面板打开也一样。
      setTab(firstTab(items));
    }
  }

  function jump(item: ActivityItem): void {
    markRead([item.id]);
    setOpen(false);
    onJump(item);
  }

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="link-btn inbox-trigger"
          aria-label={visible.length === 0 ? '通知' : '通知，' + visible.length + ' 件没看过'}
          data-kind="inbox-trigger"
        >
          通知
          {/* 没看过几件就写几，比一个小黑点好懂（挑刺 2026-12-01 第 10 条）；有等你回话的用强调色 */}
          {dots && (
            <span className={'inbox-dot' + (waiting ? ' is-accent' : '')} aria-hidden="true">
              {visible.length > 99 ? '99+' : visible.length}
            </span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="popover inbox-popover"
          sideOffset={4}
          align="end"
          data-kind="inbox-popover"
          onKeyDown={(event) => {
            // 规格 03 键盘：←→ 换页签，↑↓ 走条目，回车跳过去。
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            const items = [
              ...event.currentTarget.querySelectorAll<HTMLElement>('[data-kind="inbox-item"]'),
            ];
            if (items.length === 0) return;
            event.preventDefault();
            const at = items.indexOf(document.activeElement as HTMLElement);
            const next =
              at < 0
                ? event.key === 'ArrowDown'
                  ? 0
                  : items.length - 1
                : event.key === 'ArrowDown'
                  ? Math.min(items.length - 1, at + 1)
                  : Math.max(0, at - 1);
            items[next]?.focus();
          }}
        >
          <div
            className="inbox-tabs"
            role="tablist"
            aria-label="通知分类"
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') {
                event.preventDefault();
                changeTab(1);
              }
              if (event.key === 'ArrowLeft') {
                event.preventDefault();
                changeTab(-1);
              }
            }}
          >
            {TABS.map((entry) => {
              const count = visible.filter((item) => item.kind === entry.kind).length;
              return (
                <button
                  key={entry.kind}
                  type="button"
                  role="tab"
                  aria-selected={tab === entry.kind}
                  className={'inbox-tab' + (tab === entry.kind ? ' is-current' : '')}
                  onClick={() => setTab(entry.kind)}
                >
                  {entry.label}
                  {count > 0 ? ' ' + count : ''}
                </button>
              );
            })}
          </div>
          <div className="inbox-list" role="tabpanel">
            {current.length === 0 ? (
              <p className="inbox-empty">{EMPTY[tab]}</p>
            ) : (
              current.map((item) => {
                const seal = memberSeal(
                  look,
                  item.memberId,
                  memberDisplayName(item.memberName, item.memberId),
                );
                return (
                  <div
                    key={item.id}
                    className="inbox-item"
                    data-kind="inbox-item"
                    role="button"
                    tabIndex={0}
                    onClick={() => jump(item)}
                    onKeyDown={(event) => {
                      // 焦点在里面的「看过了」上时这两个键是按那个按钮，不跳。
                      if (jumpsOnKey(event.key, event.target === event.currentTarget)) {
                        event.preventDefault();
                        jump(item);
                      }
                    }}
                  >
                    <div className="inbox-item-top">
                      <span className="inbox-seal" style={{ background: seal.background }}>
                        {seal.text}
                      </span>
                      <b>
                        {memberDisplayName(item.memberName, item.memberId)} ·{' '}
                        {item.groupName || '小组'}
                      </b>
                      <time>{ago(item.at, now)}</time>
                    </div>
                    <p className="inbox-item-sub">{subtitle(item)}</p>
                    <button
                      type="button"
                      className="link-btn inbox-seen"
                      aria-label={
                        '看过了（' +
                        memberDisplayName(item.memberName, item.memberId) +
                        ' · ' +
                        (item.groupName || '小组') +
                        '）'
                      }
                      onClick={(event) => {
                        event.stopPropagation();
                        markRead([item.id]);
                      }}
                    >
                      看过了
                    </button>
                  </div>
                );
              })
            )}
          </div>
          <div className="inbox-foot">
            <button
              type="button"
              className="link-btn"
              disabled={current.length === 0}
              onClick={() => markRead(current.map((item) => item.id))}
            >
              这一栏都看过了
            </button>
            {undo.length > 0 && (
              <button
                type="button"
                className="link-btn inbox-undo"
                data-kind="inbox-undo"
                onClick={undoRead}
              >
                撤回
              </button>
            )}
          </div>
          <Popover.Arrow className="popover-arrow" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

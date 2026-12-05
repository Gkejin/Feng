/**
 * 点名：输入框里打「@」弹出成员名单、按后面的字筛，@ 按钮列的是同一份（useMentionList）。
 * 上下键挑、回车或 Tab 放进框里、Esc 关掉；不在岗的灰着、挑不中，上下键跳过它。
 */
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon, Popover, sealText, type MemberLook } from '@host';
import { MENTION_ALL, mentionToken } from './mention-token';
import { filterMentionChoices, type MentionChoice } from './useMentionList';

/** 一次最多列这么多个成员，再多就接着打字缩小范围；「所有成员」那行另算。 */
const SHOWN = 8;
/** 光标前是「@」加一串不带空格的字、@ 在开头或空白后面才弹：邮箱里的 @ 不算。 */
const TRIGGER = /(?:^|\s)@([^\s@]*)$/u;
/** 「所有成员」那行：筛的时候和成员一样，按名字和插进框里的字比。 */
const EVERYONE = { id: MENTION_ALL, label: '所有成员' } as const;

type LookOf = (memberId: string) => MemberLook;

/** 一行的样子：印章、名字，不在岗的标出来；「所有成员」带上插进框里的字。两份名单共用。 */
function MentionFace({
  choice,
  lookOf,
}: {
  readonly choice: MentionChoice | null;
  readonly lookOf: LookOf;
}) {
  if (choice === null) {
    return (
      <>
        <span className="seal is-all" aria-hidden="true">
          全
        </span>
        {EVERYONE.label}
        <span className="mention-id">@{MENTION_ALL}</span>
      </>
    );
  }
  return (
    <>
      <span className="seal" style={{ background: lookOf(choice.id).color }} aria-hidden="true">
        {sealText(choice.label)}
      </span>
      {choice.label}
      {choice.onDuty ? null : <span className="mention-duty">不在岗</span>}
    </>
  );
}

interface Row {
  readonly token: string;
  /** null 是「所有成员」那行。 */
  readonly choice: MentionChoice | null;
  readonly off: boolean;
}

function rowsFor(choices: readonly MentionChoice[], keyword: string): readonly Row[] {
  const members = filterMentionChoices(choices, keyword)
    .slice(0, SHOWN)
    .map((choice) => ({
      token: mentionToken(choice.label, choice.id),
      choice,
      off: !choice.onDuty,
    }));
  return filterMentionChoices([EVERYONE], keyword).length > 0
    ? [...members, { token: MENTION_ALL, choice: null, off: false }]
    : members;
}

export interface MentionPicker {
  readonly open: boolean;
  /** 挑中的那一行在名单里的编号，交给输入框的 aria-activedescendant。 */
  readonly activeId: string | undefined;
  /** 输入框的按键先给它：上下键挑、回车或 Tab 放进框里、Esc 关掉；它处理了返回 true。 */
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly content: ReactNode;
}

/** 打字 @ 弹名单：挑中的成员换掉框里的「@…」，后面补一个空格，光标落在空格后。 */
export function useMentionPicker({
  value,
  caret,
  enabled,
  choices,
  lookOf,
  put,
}: {
  readonly value: string;
  /** 光标在框里的位置。 */
  readonly caret: number;
  /** 框能打字、光标也在框里时才弹。 */
  readonly enabled: boolean;
  readonly choices: readonly MentionChoice[];
  readonly lookOf: LookOf;
  /** 换上新的整段字，光标落在 caretAt。 */
  readonly put: (next: string, caretAt: number) => void;
}): MentionPicker {
  const match = enabled ? TRIGGER.exec(value.slice(0, caret)) : null;
  const keyword = match?.[1] ?? '';
  // Esc 关掉时记下那一刻框里的字：接着打字又会打开，不用再按别的键。
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const open = match !== null && dismissed !== value;
  const rows = open ? rowsFor(choices, keyword) : [];
  const pickable = rows.filter((row) => !row.off);
  const current = pickable[Math.min(active, pickable.length - 1)];
  const activeIndex = current === undefined ? -1 : rows.indexOf(current);

  useEffect(() => {
    setActive(0);
  }, [keyword]);

  function pick(row: Row): void {
    const start = caret - keyword.length - 1;
    const after = value.slice(caret);
    const spaced = /^\s/u.test(after);
    const head = value.slice(0, start) + '@' + row.token + (spaced ? '' : ' ');
    put(head + after, head.length + (spaced ? 1 : 0));
    setDismissed(null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    // 输入法还在选字时上下键、回车归输入法。
    if (!open || event.nativeEvent.isComposing) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      setDismissed(value);
      return true;
    }
    if (current === undefined) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive(
        (index) =>
          (Math.min(index, pickable.length - 1) + step + pickable.length) % pickable.length,
      );
      return true;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.ctrlKey) {
      event.preventDefault();
      pick(current);
      return true;
    }
    return false;
  }

  const content = open ? (
    <Popover.Portal>
      <Popover.Content
        className="popover mention-picker"
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={16}
        aria-label="点名谁"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        {rows.length > 0 ? (
          <ul className="mention-options" role="listbox" aria-label="点名谁">
            {rows.map((row, index) => (
              <li
                key={row.choice?.id ?? MENTION_ALL}
                id={`mention-option-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                aria-disabled={row.off ? true : undefined}
                className={
                  'mention-item' +
                  (row.off ? ' is-off-duty' : '') +
                  (index === activeIndex ? ' is-active' : '')
                }
                onMouseEnter={() => {
                  if (!row.off) setActive(pickable.indexOf(row));
                }}
                onMouseDown={(event) => {
                  // 按下就放进框里：不让输入框先丢焦点。
                  event.preventDefault();
                  if (!row.off) pick(row);
                }}
              >
                <MentionFace choice={row.choice} lookOf={lookOf} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="mention-empty">没有名字里带「{keyword}」的成员</p>
        )}
        <div className="mention-foot">
          {/* 一个都挑不了时回车会直接把框里的字发出去，不能再写「回车放进框里」 */}
          <span>{pickable.length > 0 ? '回车放进框里 · Esc 关掉' : 'Esc 关掉'}</span>
        </div>
      </Popover.Content>
    </Popover.Portal>
  ) : null;

  return {
    open,
    activeId: activeIndex >= 0 ? `mention-option-${activeIndex}` : undefined,
    onKeyDown,
    onOpenChange: (next) => {
      if (!next) setDismissed(value);
    },
    content,
  };
}

/** @ 按钮：点开列同一份名单，点一个插进框里光标处。 */
export function MentionMenu({
  choices,
  lookOf,
  disabled,
  onPick,
}: {
  readonly choices: readonly MentionChoice[];
  readonly lookOf: LookOf;
  readonly disabled: boolean;
  readonly onPick: (token: string) => void;
}) {
  const [open, setOpen] = useState(false);

  function pick(token: string): void {
    setOpen(false);
    onPick(token);
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="icon-btn"
          aria-label="点名一个成员"
          title="点名一个成员"
          disabled={disabled}
        >
          <Icon name="at" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="popover" side="top" align="end" sideOffset={8}>
          <ul className="mention-list" aria-label="点名谁">
            {choices.map((choice) => (
              <li key={choice.id}>
                <button
                  type="button"
                  className={'mention-item' + (choice.onDuty ? '' : ' is-off-duty')}
                  disabled={!choice.onDuty}
                  onClick={() => pick(mentionToken(choice.label, choice.id))}
                >
                  <MentionFace choice={choice} lookOf={lookOf} />
                </button>
              </li>
            ))}
            <li>
              <button type="button" className="mention-item" onClick={() => pick(MENTION_ALL)}>
                <MentionFace choice={null} lookOf={lookOf} />
              </button>
            </li>
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

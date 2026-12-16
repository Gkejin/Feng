/**
 * 打「@」弹出的菜单，和斜杠菜单同一套浮层（PickerPanel）：分成员、会话、文件三类，←→ 换类。
 * 成员：按 @ 后面的字筛（useMentionList），不在岗的灰着、挑不中；挑中的换掉框里的「@…」。
 * 会话：别的会话按标题筛，挑中后把那段记录挂成引用块随下一句话发。
 * 文件：从电脑里选文件或文件夹，按本机位置挂成附件，不复制。
 * 输入框旁的 @ 按钮就是在光标处打一个「@」，弹的是同一份。
 */
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { dayLabel, Icon, MemberAvatar, type MemberLook, type SessionView } from '@host';
import { MENTION_ALL, mentionToken } from './mention-token';
import { PickerPanel, rowDomId, usePickerState, type PanelRow, type PanelTab } from './PickerPanel';
import { filterMentionChoices, type MentionChoice } from './useMentionList';

/** 一次最多列这么多个成员、会话，再多就接着打字缩小范围；「所有人」那行另算。 */
const SHOWN = 8;
/** 光标前是「@」加一串不带空格的字、@ 在开头或空白后面才弹：邮箱里的 @ 不算。 */
const TRIGGER = /(?:^|\s)@([^\s@]*)$/u;
/** 「所有人」那行：叫法和插进框里的字是同一个，筛的时候和成员一样按名字比。 */
const EVERYONE = { id: MENTION_ALL, label: MENTION_ALL } as const;

type LookOf = (memberId: string) => MemberLook;

/** 成员一行的印章：名字头一个字，颜色跟成员走；「所有人」写「全」。 */
function Seal({
  choice,
  lookOf,
}: {
  readonly choice: MentionChoice | null;
  readonly lookOf: LookOf;
}) {
  if (choice === null) {
    return (
      <span className="seal is-all" aria-hidden="true">
        全
      </span>
    );
  }
  // 成员头像全软件走 MemberAvatar：有官方图标画图标，没有的才用字印（走查第 17、35 条）。
  return <MemberAvatar memberId={choice.id} label={choice.label} color={lookOf(choice.id).color} />;
}

function memberName(choice: MentionChoice | null): ReactNode {
  if (choice === null) return EVERYONE.label;
  return (
    <>
      {choice.label}
      {choice.onDuty ? null : <span className="mention-duty">不在岗</span>}
    </>
  );
}

function squash(value: string): string {
  return value.replace(/\s+/gu, '').toLowerCase();
}

/** 会话按标题筛：去掉空格、不分大小写；新的在前，当前这个和归档、删掉的不列。 */
export function sessionChoices(
  sessions: readonly SessionView[],
  currentId: string,
  keyword: string,
): readonly SessionView[] {
  const wanted = squash(keyword);
  return sessions
    .filter(
      (session) =>
        session.id !== currentId &&
        !session.archived &&
        session.deletedAt === undefined &&
        (wanted === '' || squash(session.title).includes(wanted)),
    )
    .slice()
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, SHOWN);
}

export interface MentionPicker {
  readonly open: boolean;
  /** 挑中的那一行在名单里的编号，交给输入框的 aria-activedescendant。 */
  readonly activeId: string | undefined;
  /** 输入框的按键先给它：上下键挑、左右换类、回车或 Tab 放进框里、Esc 关掉；它处理了返回 true。 */
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly content: ReactNode;
}

/** 打字 @ 弹菜单：挑中的成员换掉框里的「@…」，后面补一个空格，光标落在空格后；别的类先去掉「@…」再办。 */
export function useMentionPicker({
  value,
  caret,
  enabled,
  choices,
  lookOf,
  sessions,
  currentSessionId,
  put,
  onSession,
  onFile,
  onFolder,
}: {
  readonly value: string;
  /** 光标在框里的位置。 */
  readonly caret: number;
  /** 框能打字、光标也在框里时才弹。 */
  readonly enabled: boolean;
  readonly choices: readonly MentionChoice[];
  readonly lookOf: LookOf;
  readonly sessions: readonly SessionView[];
  readonly currentSessionId: string;
  /** 换上新的整段字，光标落在 caretAt。 */
  readonly put: (next: string, caretAt: number) => void;
  readonly onSession: (session: SessionView) => void;
  readonly onFile: () => void;
  readonly onFolder: () => void;
}): MentionPicker {
  const match = enabled ? TRIGGER.exec(value.slice(0, caret)) : null;
  const keyword = match?.[1] ?? '';
  // Esc 关掉时记下那一刻框里的字：接着打字又会打开，不用再按别的键。
  const [dismissed, setDismissed] = useState<string | null>(null);
  const open = match !== null && dismissed !== value;
  // 框里的字一变就忘掉这次 Esc：删光后再按 @ 按钮、又打出同样的「@」，菜单照样弹。
  useEffect(() => {
    if (dismissed !== null && dismissed !== value) setDismissed(null);
  }, [dismissed, value]);

  const members = filterMentionChoices(choices, keyword).slice(0, SHOWN);
  const memberRows: PanelRow[] = members.map((choice) => ({
    key: choice.id,
    icon: <Seal choice={choice} lookOf={lookOf} />,
    name: memberName(choice),
    off: !choice.onDuty,
    className: 'mention-item',
  }));
  if (filterMentionChoices([EVERYONE], keyword).length > 0) {
    memberRows.push({
      key: MENTION_ALL,
      icon: <Seal choice={null} lookOf={lookOf} />,
      name: memberName(null),
      className: 'mention-item',
    });
  }
  const sessionRows: PanelRow[] = (
    open ? sessionChoices(sessions, currentSessionId, keyword) : []
  ).map((session) => ({
    key: session.id,
    icon: <Icon name="message" small />,
    name: session.title === '' ? '新对话' : session.title,
    hint: dayLabel(session.updatedAt, Date.now()),
  }));
  const fileRows: PanelRow[] = [
    { key: 'file', icon: <Icon name="file" small />, name: '文件', hint: '按本机位置附上，不复制' },
    {
      key: 'folder',
      icon: <Icon name="folder" small />,
      name: '文件夹',
      hint: '按本机位置附上，不复制',
    },
  ];
  const tabs: readonly PanelTab[] = [
    {
      id: 'member',
      label: '成员',
      listLabel: '点名谁',
      listClass: 'mention-options',
      rows: memberRows,
      empty: `没有名字里带「${keyword}」的成员`,
    },
    {
      id: 'session',
      label: '会话',
      listLabel: '引用哪个会话',
      rows: sessionRows,
      empty: keyword === '' ? '还没有别的会话' : `没有标题里带「${keyword}」的会话`,
    },
    { id: 'file', label: '文件', listLabel: '附上什么', rows: fileRows, empty: '' },
  ];

  /** 去掉框里光标前的「@…」，交回去掉后的字和光标位置。 */
  function withoutToken(): { readonly next: string; readonly at: number } {
    const start = caret - keyword.length - 1;
    return { next: value.slice(0, start) + value.slice(caret), at: start };
  }

  function pick(tab: PanelTab, row: PanelRow): void {
    setDismissed(null);
    if (tab.id === 'member') {
      const choice = members.find((item) => item.id === row.key);
      const token = choice === undefined ? MENTION_ALL : mentionToken(choice.label, choice.id);
      const start = caret - keyword.length - 1;
      const after = value.slice(caret);
      const spaced = /^\s/u.test(after);
      const head = value.slice(0, start) + '@' + token + (spaced ? '' : ' ');
      put(head + after, head.length + (spaced ? 1 : 0));
      return;
    }
    const { next, at } = withoutToken();
    put(next, at);
    if (tab.id === 'session') {
      const session = sessions.find((item) => item.id === row.key);
      if (session !== undefined) onSession(session);
    } else if (row.key === 'folder') {
      onFolder();
    } else {
      onFile();
    }
  }

  const state = usePickerState({
    open,
    resetKey: keyword,
    tabs,
    pick,
    close: () => setDismissed(value),
  });
  const current = tabs[state.tab];

  return {
    open,
    activeId:
      open && current !== undefined && state.active >= 0
        ? rowDomId('mention', current, state.active)
        : undefined,
    onKeyDown: state.onKeyDown,
    onOpenChange: (next) => {
      if (!next) setDismissed(value);
    },
    content: open ? (
      <PickerPanel
        idPrefix="mention"
        className="mention-picker"
        label="@ 菜单"
        tabs={tabs}
        state={state}
        onPick={pick}
      />
    ) : null,
  };
}

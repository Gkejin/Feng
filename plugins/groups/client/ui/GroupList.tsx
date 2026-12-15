import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  currentSessionId,
  dayLabel,
  Icon,
  isUserItem,
  NoticeBar,
  NoticeFrame,
  Popover,
  runningInGroup,
  sealText,
  shownSessionId,
  useHost,
  type GroupView,
  type SessionView,
  type WorkspaceData,
} from '@host';
import { pendingInGroup } from './reducer';
import { renameKeyAction } from './rename-keys';

import {
  archiveSessionAndSwitch,
  emptyTrash,
  purgeSession,
  trashSessionAndSwitch,
  trashSessionsAndSwitch,
  untrashSession,
  untrashSessionAndOpen,
  untrashSessions,
  jumpToSession,
  openSession,
  renameSession,
  restoreSession,
  searchSessions,
  switchGroup,
  useLookOf,
  usePendingCards,
  useUi,
  useWorkspace,
  useWorkspaceService,
} from './session';
import { failureReason } from './send-failure';

function lastActive(data: WorkspaceData, group: GroupView): number {
  let latest = group.createdAt;
  for (const session of data.sessions) {
    if (session.groupId === group.id) {
      latest = Math.max(latest, session.updatedAt);
    }
  }
  return latest;
}

function previewOf(
  data: WorkspaceData,
  group: GroupView,
  labelOf: (memberId: string) => string,
): string {
  const sessionId = currentSessionId(data, group.id);
  if (sessionId === '') {
    return '还没说过话';
  }
  const items = data.timelines[sessionId]?.items ?? [];
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item !== undefined && ['user', 'message', 'member'].includes(item.role)) {
      const who = isUserItem(item) ? '你' : labelOf(item.memberId);
      return `${who}：${item.text.replace(/\s+/g, ' ')}`;
    }
  }
  const title = data.sessions.find((session) => session.id === sessionId)?.title ?? '';
  return title === '' ? '还没说过话' : title;
}

/** 命中片段加字重，按大小写不敏感切分；没有命中就原样给文字。 */
function highlight(text: string, needle: string) {
  if (needle === '') {
    return text;
  }
  const lower = text.toLowerCase();
  const folded = needle.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  let at = lower.indexOf(folded, from);
  while (at >= 0) {
    if (at > from) {
      parts.push(text.slice(from, at));
    }
    parts.push(
      <strong className="hit" key={at}>
        {text.slice(at, at + folded.length)}
      </strong>,
    );
    from = at + folded.length;
    at = lower.indexOf(folded, from);
  }
  if (from < text.length) {
    parts.push(text.slice(from));
  }
  return parts;
}

/** 正文里的「N 分钟」「N 条」整体不拆行：包进一个不换行元素，中文字之间也不断。 */
const NOTICE_KEEP = /(\d+\s*(?:分钟|条))/g;

function renderNoticeText(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(NOTICE_KEEP)) {
    const at = match.index ?? 0;
    if (at > last) parts.push(text.slice(last, at));
    parts.push(
      <span className="notice-bar-keep" key={'keep-' + index}>
        {match[0]}
      </span>,
    );
    index += 1;
    last = at + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

type Notice =
  | { readonly kind: 'archived'; readonly text: string; readonly undoId: string }
  | { readonly kind: 'deleted'; readonly text: string; readonly undoId: string }
  | {
      readonly kind: 'deletedMany';
      readonly text: string;
      readonly undoIds: readonly string[];
      /** 删时中栏正看着、被换走的那条；撤销后跳回它，没有是空串。 */
      readonly reopenId: string;
    }
  | { readonly kind: 'resumed'; readonly text: string }
  | { readonly kind: 'error'; readonly text: string; readonly retry: () => void }
  | null;

/** 左栏：搜索、群、当前群下的对话、成员。当前群靠墨色竖线，当前对话靠底色加字重。 */
export function GroupList() {
  const data = useWorkspace();
  const host = useHost();
  const openDialog = useUi((store) => store.openDialog);
  const sessionNotice = useUi((store) => store.sessionNotice);
  const clearSessionNotice = useUi((store) => store.clearSessionNotice);
  const lookOf = useLookOf();
  const waitingCards = usePendingCards();
  const workspace = useWorkspaceService();
  const [keyword, setKeyword] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  /** 勾选删除：开着时每行前面一个勾选框，不再点开对话。 */
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  /** 一次删很多、清空最近删除时正在办的那句话；办完清空。几百条要等一会儿，别让人以为没点上。 */
  const [bulkBusy, setBulkBusy] = useState('');
  /** 右键打开时菜单出在鼠标处；点「⋯」按钮打开时为 null，菜单贴着按钮。 */
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  /** 还没等到后台回话的删除：撤销要排在它后面发。 */
  const trashing = useRef(new Map<string, Promise<void>>());
  const now = Date.now();
  const needle = keyword.trim();
  const current = shownSessionId(data);
  const groups = [...data.groups].sort(
    (left, right) => lastActive(data, right) - lastActive(data, left),
  );
  const groupResults = groups.filter(
    (group) => needle === '' || group.name.toLowerCase().includes(needle.toLowerCase()),
  );
  const active = data.groups.find((group) => group.id === data.activeGroupId) ?? null;
  const busy = active === null ? [] : runningInGroup(data, active.id);
  const paused = data.memberPauses;
  const shownNoticeId = useRef<number | null>(null);

  // 恢复提示不自动消失；同一条只展示一次，用户关上后不被下一份状态带回来。
  useEffect(() => {
    const next = data.memberNotice;
    if (next === null || shownNoticeId.current === next.id) return;
    shownNoticeId.current = next.id;
    setNotice({ kind: 'resumed', text: next.text });
  }, [data.memberNotice]);

  function toggleMemberPause(memberId: string, label: string): void {
    const isPaused = paused[memberId] !== undefined;
    const action = isPaused ? workspace.resumeMember : workspace.pauseMember;
    void action(memberId).catch((error: unknown) => {
      setNotice({
        kind: 'error',
        text: `没能${isPaused ? '继续' : '暂停'}「${label}」：${failureReason(error).text}`,
        retry: () => toggleMemberPause(memberId, label),
      });
    });
  }

  const groupSessions = active === null ? [] : data.sessions.filter((s) => s.groupId === active.id);
  const trashedSessions = groupSessions
    .filter((s) => s.deletedAt !== undefined)
    .sort((left, right) => (right.deletedAt ?? 0) - (left.deletedAt ?? 0));
  const liveSessions = groupSessions
    .filter((s) => !s.archived && s.deletedAt === undefined)
    .sort((left, right) => right.updatedAt - left.updatedAt);
  const archivedSessions = groupSessions
    .filter((s) => s.archived && s.deletedAt === undefined)
    .sort(
      (left, right) => (right.archivedAt ?? right.updatedAt) - (left.archivedAt ?? left.updatedAt),
    );
  const activeSessions = new Set(groupSessions.map((session) => session.id));
  const asking = new Set(
    waitingCards
      .filter((card) => activeSessions.has(card.conversationId))
      .map((card) => card.memberId),
  );

  // 换了群就退出勾选，免得勾着上一个群的对话。
  const activeId = active?.id ?? '';
  useEffect(() => {
    setSelecting(false);
    setPicked(new Set());
  }, [activeId]);

  /** 这个群里还能删的：没删、也没有成员在回话。 */
  const deletable = [...liveSessions, ...archivedSessions].filter(
    (session) => (data.running[session.id] ?? []).length === 0,
  );
  const pickedHere = deletable.filter((session) => picked.has(session.id));

  function togglePick(sessionId: string): void {
    setPicked((before) => {
      const next = new Set(before);
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
  }

  function stopSelecting(): void {
    setSelecting(false);
    setPicked(new Set());
  }

  /** 删勾选的几条：一起进「最近删除」，提示条一个「撤销」整批拿回来。 */
  function doDeletePicked(): void {
    const ids = pickedHere.map((session) => session.id);
    if (ids.length === 0 || bulkBusy !== '') return;
    setBulkBusy(`正在删除 ${ids.length} 个对话…`);
    void trashSessionsAndSwitch(ids)
      .finally(() => setBulkBusy(''))
      .then((reopenId) => {
        stopSelecting();
        setNotice({
          kind: 'deletedMany',
          text: `已把 ${ids.length} 个对话移到最近删除，7 天内可以恢复`,
          undoIds: ids,
          reopenId,
        });
      })
      .catch((error: unknown) => {
        setNotice({
          kind: 'error',
          text: `没能删除选中的 ${ids.length} 个对话：${failureReason(error).text}`,
          retry: () => doDeletePicked(),
        });
      });
  }

  /** 删这个小组的全部对话（连归档的）：小组本身留着；一次删很多，先问一次。 */
  function doDeleteAll(group: { readonly id: string; readonly name: string }): void {
    const ids = deletable.map((session) => session.id);
    if (ids.length === 0 || bulkBusy !== '') return;
    if (
      !window.confirm(
        `把「${group.name}」里的 ${ids.length} 个对话都移到最近删除？7 天内可以恢复，小组本身留着。`,
      )
    ) {
      return;
    }
    setBulkBusy(`正在删除 ${ids.length} 个对话…`);
    // 按确认框里说的这一批编号删（复审第四节）：以前让后台按小组删，正在回话的、确认后才新建的也被删，
    // 撤销名单却只有界面算的这批，多删的撤不回来。
    void trashSessionsAndSwitch(ids)
      .finally(() => setBulkBusy(''))
      .then((reopenId) => {
        stopSelecting();
        setNotice({
          kind: 'deletedMany',
          text: `已把「${group.name}」的 ${ids.length} 个对话移到最近删除，7 天内可以恢复`,
          undoIds: ids,
          reopenId,
        });
      })
      .catch((error: unknown) => {
        setNotice({
          kind: 'error',
          text: `没能删除「${group.name}」的对话：${failureReason(error).text}`,
          retry: () => doDeleteAll(group),
        });
      });
  }

  function undoDeleteMany(sessionIds: readonly string[], reopenId: string): void {
    setNotice(null);
    void untrashSessions(sessionIds, reopenId).catch((error: unknown) => {
      setNotice({
        kind: 'error',
        text: `没能撤销删除：${failureReason(error).text}`,
        retry: () => undoDeleteMany(sessionIds, reopenId),
      });
    });
  }

  function onKeyword(value: string): void {
    setKeyword(value);
    void searchSessions(value);
  }

  function startRename(session: SessionView): void {
    setMenuFor(null);
    setRenaming({ id: session.id, value: session.title });
  }

  function commitRename(session: SessionView): void {
    const state = renaming;
    setRenaming(null);
    if (state?.id !== session.id || !state.value.trim()) {
      return;
    }
    if (state.value.trim() === session.title) {
      return;
    }
    rename(session, state.value.trim());
  }

  /** 改名失败给提示条，重试再失败接着提示，不悄悄吞掉。 */
  function rename(session: SessionView, name: string): void {
    void renameSession(session.id, name).catch((error: unknown) => {
      setNotice({
        kind: 'error',
        text: `没能给「${session.title}」改名：${failureReason(error).text}`,
        retry: () => rename(session, name),
      });
    });
  }

  function doArchive(session: SessionView): void {
    setMenuFor(null);
    void archiveSessionAndSwitch(session.id)
      .then(() => {
        setNotice({ kind: 'archived', text: `已归档「${session.title}」`, undoId: session.id });
      })
      .catch((error: unknown) => {
        setNotice({
          kind: 'error',
          text: `没能归档「${session.title}」：${failureReason(error).text}`,
          retry: () => doArchive(session),
        });
      });
  }

  /**
   * 删除：先进「最近删除」，7 天内能恢复；提示条带撤销，过后去「最近删除」里也找得回。
   * 提示条一点就出，不等后台回话（真机复测第 7 条：删完 2 秒还没出来）；后台没删成再换成报错。
   */
  function doDelete(session: SessionView): void {
    setMenuFor(null);
    const done = trashSessionAndSwitch(session.id);
    trashing.current.set(session.id, done);
    setNotice({
      kind: 'deleted',
      text: `已把「${session.title}」移到最近删除，7 天内可以恢复`,
      undoId: session.id,
    });
    void done
      .catch((error: unknown) => {
        setNotice({
          kind: 'error',
          text: `没能删除「${session.title}」：${failureReason(error).text}`,
          retry: () => doDelete(session),
        });
      })
      .finally(() => {
        if (trashing.current.get(session.id) === done) trashing.current.delete(session.id);
      });
  }

  /** 撤销删除：拿回来后中栏跳回这条对话；删的那条命令还没回话就先等它，免得撤销抢在删除前面。 */
  function undoDelete(sessionId: string): void {
    setNotice(null);
    const pending = trashing.current.get(sessionId) ?? Promise.resolve();
    void pending
      .catch(() => undefined)
      .then(() => untrashSessionAndOpen(sessionId))
      .catch((error: unknown) => {
        setNotice({
          kind: 'error',
          text: `没能撤销删除：${failureReason(error).text}`,
          retry: () => undoDelete(sessionId),
        });
      });
  }

  function doUntrash(session: SessionView): void {
    setMenuFor(null);
    void untrashSession(session.id).catch((error: unknown) => {
      setNotice({
        kind: 'error',
        text: `没能把「${session.title}」从「最近删除」里恢复：${failureReason(error).text}`,
        retry: () => doUntrash(session),
      });
    });
  }

  /** 彻底删找不回，先问一次。 */
  function doPurge(session: SessionView): void {
    setMenuFor(null);
    if (!window.confirm(`彻底删除「${session.title}」？连同里面的消息一起删，删了找不回。`)) return;
    void purgeSession(session.id).catch((error: unknown) => {
      setNotice({
        kind: 'error',
        text: `没能彻底删除「${session.title}」：${failureReason(error).text}`,
        retry: () => doPurge(session),
      });
    });
  }

  function doEmptyTrash(count: number): void {
    if (!window.confirm(`清空「最近删除」里的 ${count} 个对话？连同消息一起删，删了找不回。`)) {
      return;
    }
    // 只清这个小组的：这里列的、数的都是这个小组的。
    setBulkBusy(`正在彻底删除 ${count} 个对话…`);
    void emptyTrash(active?.id)
      .finally(() => setBulkBusy(''))
      .catch((error: unknown) => {
        setNotice({
          kind: 'error',
          text: `没能清空「最近删除」：${failureReason(error).text}`,
          retry: () => doEmptyTrash(count),
        });
      });
  }

  function doRestore(session: SessionView): void {
    setMenuFor(null);
    void restoreSession(session.id).catch((error: unknown) => {
      setNotice({
        kind: 'error',
        text: `没能恢复已归档的「${session.title}」：${failureReason(error).text}`,
        retry: () => doRestore(session),
      });
    });
  }

  function undoArchive(sessionId: string): void {
    setNotice(null);
    void restoreSession(sessionId)
      .then(() => openSession(sessionId))
      .catch((error: unknown) => {
        setNotice({
          kind: 'error',
          text: `没能撤销归档：${failureReason(error).text}`,
          retry: () => undoArchive(sessionId),
        });
      });
  }

  /** 「最近删除」里的一行：只能看标题、恢复或彻底删，点开不进对话。 */
  function trashRow(session: SessionView) {
    return (
      <li key={session.id} data-session-id={session.id}>
        <div className="session-row">
          <span className="session-item is-trashed" title={session.title}>
            <span className="session-title">{session.title}</span>
          </span>
          <Popover.Root
            open={menuFor === session.id}
            onOpenChange={(open) => setMenuFor(open ? session.id : null)}
          >
            <Popover.Trigger asChild>
              <button
                type="button"
                className="icon-btn session-menu-btn"
                aria-label={`「${session.title}」的更多操作`}
                title="更多操作"
              >
                <Icon name="dots" small />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content className="popover" side="right" align="start" sideOffset={4}>
                <ul className="menu-list" aria-label={`「${session.title}」的操作`}>
                  <li>
                    <button type="button" onClick={() => doUntrash(session)}>
                      <Icon name="undo" small />
                      恢复
                    </button>
                  </li>
                  <li>
                    <button type="button" className="menu-danger" onClick={() => doPurge(session)}>
                      <Icon name="trash" small />
                      彻底删除
                    </button>
                  </li>
                </ul>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      </li>
    );
  }

  function sessionRow(session: SessionView, archived: boolean) {
    const selected = !data.newSessionPending && session.id === current;
    const title = session.title;
    const runningHere = data.running[session.id] ?? [];
    const isRenaming = renaming?.id === session.id;
    if (selecting) {
      const locked = runningHere.length > 0;
      return (
        <li key={session.id} data-session-id={session.id}>
          <div className="session-row">
            <label className="session-item session-pick" title={session.fullTitle ?? title}>
              <input
                type="checkbox"
                aria-label={`选中「${title}」`}
                checked={!locked && picked.has(session.id)}
                disabled={locked}
                onChange={() => togglePick(session.id)}
              />
              <span className="session-title">{title}</span>
              {locked ? (
                <span className="session-live">在回话</span>
              ) : archived ? (
                <span className="session-tag">已归档</span>
              ) : (
                <span className="session-day">{dayLabel(session.updatedAt, now)}</span>
              )}
            </label>
          </div>
        </li>
      );
    }
    return (
      <li key={session.id} data-session-id={session.id}>
        <div className="session-row">
          {isRenaming ? (
            <input
              className="session-rename"
              aria-label={`给「${title}」起新名字`}
              maxLength={40}
              autoFocus
              value={renaming?.value ?? ''}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setRenaming({ id: session.id, value: event.target.value })}
              onBlur={() => commitRename(session)}
              onKeyDown={(event) => {
                const action = renameKeyAction(event.key, event.nativeEvent.isComposing);
                if (action === 'commit') {
                  event.preventDefault();
                  commitRename(session);
                } else if (action === 'cancel') {
                  event.preventDefault();
                  setRenaming(null);
                }
              }}
            />
          ) : (
            <button
              type="button"
              className="session-item"
              aria-current={selected ? 'true' : undefined}
              title={session.fullTitle ?? title}
              onClick={() => openSession(session.id)}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenuAt({ x: event.clientX, y: event.clientY });
                setMenuFor(session.id);
              }}
              onKeyDown={(event) => {
                if (event.key === 'F2') {
                  event.preventDefault();
                  startRename(session);
                }
              }}
            >
              <span className="session-title">{archived ? title : highlight(title, needle)}</span>
              {archived ? (
                <span className="session-tag">已归档</span>
              ) : runningHere.length > 0 ? (
                <span className="session-live">在回话</span>
              ) : (
                <span className="session-day">{dayLabel(session.updatedAt, now)}</span>
              )}
            </button>
          )}
          {!isRenaming && !archived && (
            <Popover.Root
              open={menuFor === session.id}
              onOpenChange={(open) => {
                if (open) setMenuAt(null);
                setMenuFor(open ? session.id : null);
              }}
            >
              {menuAt !== null && menuFor === session.id && (
                <Popover.Anchor
                  className="session-menu-anchor"
                  style={{ left: menuAt.x, top: menuAt.y }}
                />
              )}
              <Popover.Trigger asChild>
                <button
                  type="button"
                  className="icon-btn session-menu-btn"
                  aria-label={`「${title}」的更多操作`}
                  title="更多操作"
                >
                  <Icon name="dots" small />
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content className="popover" side="right" align="start" sideOffset={4}>
                  <ul className="menu-list" aria-label={`「${title}」的操作`}>
                    <li>
                      <button type="button" onClick={() => startRename(session)}>
                        <Icon name="pencil" small />
                        改名
                      </button>
                    </li>
                    <li>
                      <button type="button" onClick={() => doArchive(session)}>
                        <Icon name="file" small />
                        归档
                      </button>
                    </li>
                    <li>
                      <button
                        type="button"
                        className="menu-danger"
                        onClick={() => doDelete(session)}
                      >
                        <Icon name="trash" small />
                        删除
                      </button>
                    </li>
                  </ul>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          )}
          {!isRenaming && archived && (
            <Popover.Root
              open={menuFor === session.id}
              onOpenChange={(open) => {
                if (open) setMenuAt(null);
                setMenuFor(open ? session.id : null);
              }}
            >
              {menuAt !== null && menuFor === session.id && (
                <Popover.Anchor
                  className="session-menu-anchor"
                  style={{ left: menuAt.x, top: menuAt.y }}
                />
              )}
              <Popover.Trigger asChild>
                <button
                  type="button"
                  className="icon-btn session-menu-btn"
                  aria-label={`「${title}」的更多操作`}
                  title="更多操作"
                >
                  <Icon name="dots" small />
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content className="popover" side="right" align="start" sideOffset={4}>
                  <ul className="menu-list" aria-label={`「${title}」的操作`}>
                    <li>
                      <button type="button" onClick={() => doRestore(session)}>
                        <Icon name="undo" small />
                        恢复
                      </button>
                    </li>
                    <li>
                      <button
                        type="button"
                        className="menu-danger"
                        onClick={() => doDelete(session)}
                      >
                        <Icon name="trash" small />
                        删除
                      </button>
                    </li>
                  </ul>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          )}
        </div>
      </li>
    );
  }

  const searching = needle !== '';
  const nothingFound =
    searching &&
    groupResults.length === 0 &&
    data.matches.length === 0 &&
    data.messageMatches.length === 0;

  return (
    <>
      <label className="side-search">
        <Icon name="search" />
        <input
          type="search"
          aria-label="搜索帮手小组和对话"
          placeholder="搜索小组和对话"
          value={keyword}
          onChange={(event) => onKeyword(event.target.value)}
        />
      </label>
      {!searching && (
        <div className="side-sec">
          <span>帮手小组</span>
          <button
            type="button"
            className="side-add"
            aria-label="新建帮手小组"
            onClick={() => openDialog('new')}
          >
            <Icon name="plus" small />
            新建
          </button>
        </div>
      )}
      {data.ready && data.groups.length === 0 && !searching && (
        <p className="side-empty">还没有帮手小组，点上面的「新建」建一个</p>
      )}
      {nothingFound && (
        <p className="side-empty">没找到含「{needle}」的帮手小组、对话或消息，换个词试试</p>
      )}

      {searching ? (
        <>
          {groupResults.length > 0 && (
            <>
              <div className="side-sec">
                <span>帮手小组</span>
              </div>
              <ul className="group-list" aria-label="帮手小组的搜索结果">
                {groupResults.map((group) => (
                  <li key={group.id}>
                    <button
                      type="button"
                      className="group-item"
                      onClick={() => {
                        void switchGroup(group.id);
                        onKeyword('');
                      }}
                    >
                      <span className="group-name">{highlight(group.name, needle)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {data.matches.length > 0 && (
            <>
              <div className="side-sec">
                <span>对话</span>
              </div>
              <ul className="group-list" aria-label="对话的搜索结果">
                {data.matches.map((session) => {
                  const group = data.groups.find((item) => item.id === session.groupId);
                  return (
                    <li key={session.id}>
                      <button
                        type="button"
                        className="session-item search-match"
                        onClick={() => {
                          void jumpToSession(session.id);
                          onKeyword('');
                        }}
                      >
                        <span className="session-title">{highlight(session.title, needle)}</span>
                        <span className="session-group">
                          {session.archived ? '已归档 · ' : ''}
                          {group?.name ?? ''}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {data.messageMatches.length > 0 && (
            <>
              <div className="side-sec">
                <span>消息</span>
              </div>
              <ul className="group-list" aria-label="消息的搜索结果">
                {data.messageMatches.map((hit) => {
                  const session = data.sessions.find((item) => item.id === hit.sessionId);
                  return (
                    <li key={hit.messageId}>
                      <button
                        type="button"
                        className="session-item search-match message-match"
                        onClick={() => {
                          host.navigation.request('message', {
                            sessionId: hit.sessionId,
                            itemId: hit.messageId,
                          });
                          onKeyword('');
                        }}
                      >
                        <span className="session-title">{highlight(hit.snippet, needle)}</span>
                        <span className="session-group">{session?.title ?? ''}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </>
      ) : (
        <>
          <ul className="group-list" aria-label="帮手小组列表">
            {groups.map((group) => {
              const pending = pendingInGroup(data, waitingCards, group.id);
              const replying = runningInGroup(data, group.id).length;
              return (
                <li key={group.id}>
                  <button
                    type="button"
                    className="group-item"
                    aria-current={group.id === data.activeGroupId ? 'true' : undefined}
                    onClick={() => void switchGroup(group.id)}
                  >
                    <span className="group-name">{group.name}</span>
                    {pending > 0 ? (
                      <span className="group-badge is-hot">{pending} 件等你批准</span>
                    ) : replying > 0 ? (
                      <span className="group-badge is-live">在回话</span>
                    ) : (
                      <span className="group-badge">{dayLabel(lastActive(data, group), now)}</span>
                    )}
                    <span className="group-preview">
                      {previewOf(data, group, (memberId) => lookOf(memberId).label)}
                    </span>
                  </button>
                  {group.id === active?.id && (
                    <ul className="session-list" aria-label={`「${active.name}」的对话`}>
                      {bulkBusy !== '' && (
                        <li className="session-tools" role="status">
                          {bulkBusy}
                        </li>
                      )}
                      {bulkBusy === '' && deletable.length > 0 && !selecting && (
                        <li className="session-tools">
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => {
                              setSelecting(true);
                              setPicked(new Set());
                            }}
                          >
                            选择
                          </button>
                          <button
                            type="button"
                            className="link-btn menu-danger"
                            aria-label={`删除「${active.name}」的全部 ${deletable.length} 个对话`}
                            onClick={() => doDeleteAll(active)}
                          >
                            全部删除
                          </button>
                        </li>
                      )}
                      {bulkBusy === '' && selecting && (
                        <li className="session-tools" aria-label="勾选删除">
                          <span className="session-tools-count">已选 {pickedHere.length} 个</span>
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() =>
                              setPicked(
                                pickedHere.length === deletable.length
                                  ? new Set()
                                  : new Set(deletable.map((session) => session.id)),
                              )
                            }
                          >
                            {pickedHere.length === deletable.length ? '全不选' : '全选'}
                          </button>
                          <button
                            type="button"
                            className="link-btn menu-danger"
                            disabled={pickedHere.length === 0}
                            onClick={doDeletePicked}
                          >
                            删除选中的
                          </button>
                          <button type="button" className="link-btn" onClick={stopSelecting}>
                            取消
                          </button>
                        </li>
                      )}
                      {data.newSessionPending && (
                        <li>
                          <div className="session-item is-new" aria-current="true">
                            <span className="session-title">新对话</span>
                          </div>
                        </li>
                      )}
                      {liveSessions
                        .slice(0, expanded || selecting ? undefined : 5)
                        .map((session) => sessionRow(session, false))}
                      {!expanded && !selecting && liveSessions.length > 5 && (
                        <li>
                          <button
                            type="button"
                            className="link-btn more-sessions"
                            onClick={() => setExpanded(true)}
                          >
                            展开其余 {liveSessions.length - 5} 个对话
                          </button>
                        </li>
                      )}
                      {expanded && !selecting && liveSessions.length > 5 && (
                        <li>
                          <button
                            type="button"
                            className="link-btn more-sessions"
                            aria-label="收起，只留最近 5 个对话"
                            onClick={() => setExpanded(false)}
                          >
                            收起
                          </button>
                        </li>
                      )}
                      {archivedSessions.length > 0 && (
                        <li>
                          <button
                            type="button"
                            className="archived-toggle"
                            aria-expanded={archivedOpen}
                            onClick={() => setArchivedOpen(!archivedOpen)}
                          >
                            已归档 {archivedSessions.length} 个
                            <Icon name={archivedOpen ? 'chevronDown' : 'chevronRight'} small />
                          </button>
                          {archivedOpen && (
                            <ul className="session-list is-archived" aria-label="已归档的对话">
                              {archivedSessions.map((session) => sessionRow(session, true))}
                            </ul>
                          )}
                        </li>
                      )}
                      {trashedSessions.length > 0 && (
                        <li>
                          <button
                            type="button"
                            className="archived-toggle"
                            aria-expanded={trashOpen}
                            onClick={() => setTrashOpen(!trashOpen)}
                          >
                            最近删除 {trashedSessions.length} 个
                            <Icon name={trashOpen ? 'chevronDown' : 'chevronRight'} small />
                          </button>
                          {trashOpen && (
                            <>
                              <p className="trash-hint">放满 7 天自动彻底删除</p>
                              {/* 放在列表上面：几百条时不用翻到底才找得到。 */}
                              <button
                                type="button"
                                className="link-btn menu-danger trash-empty"
                                disabled={bulkBusy !== ''}
                                onClick={() => doEmptyTrash(trashedSessions.length)}
                              >
                                清空最近删除
                              </button>
                              <ul className="session-list is-archived" aria-label="最近删除">
                                {trashedSessions.map((session) => trashRow(session))}
                              </ul>
                            </>
                          )}
                        </li>
                      )}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>

          {sessionNotice !== '' && (
            <div className="notice-bar" role="status">
              <span className="notice-bar-text">{sessionNotice}</span>
              <button type="button" className="link-btn" onClick={clearSessionNotice}>
                关上
              </button>
            </div>
          )}

          {notice !== null && notice.kind === 'resumed' ? (
            <NoticeBar
              className="member-resume-notice"
              text={notice.text}
              role="status"
              onClose={() => setNotice(null)}
            />
          ) : null}

          {/* 删除、归档、出错的提示进窗口底部的提示栈，不夹在小组列表和成员中间（2026-12-14 真机走查）。 */}
          {notice !== null && notice.kind !== 'resumed' ? (
            <NoticeFrame
              className="app-notice side-undo-notice"
              role={notice.kind === 'error' ? 'alert' : 'status'}
            >
              <span className="app-notice-text">{renderNoticeText(notice.text)}</span>
              {notice.kind === 'archived' ||
              notice.kind === 'deleted' ||
              notice.kind === 'deletedMany' ? (
                <button
                  type="button"
                  className="link-btn"
                  onClick={() =>
                    notice.kind === 'archived'
                      ? undoArchive(notice.undoId)
                      : notice.kind === 'deleted'
                        ? undoDelete(notice.undoId)
                        : undoDeleteMany(notice.undoIds, notice.reopenId)
                  }
                >
                  撤销
                </button>
              ) : (
                <button type="button" className="link-btn" onClick={notice.retry}>
                  重试
                </button>
              )}
              <button
                type="button"
                className="link-btn app-notice-close"
                onClick={() => setNotice(null)}
              >
                关上
              </button>
            </NoticeFrame>
          ) : null}

          {active !== null && active.members.length > 0 && (
            <>
              <div className="side-sec">
                <span>小组成员</span>
              </div>
              <ul className="person-list" aria-label={`「${active.name}」的成员`}>
                {active.members.map((member) => {
                  const look = lookOf(member.id);
                  const isPaused = paused[member.id] !== undefined;
                  const state = isPaused
                    ? { text: '暂停中', tone: 'is-paused' }
                    : asking.has(member.id)
                      ? { text: '等你批准', tone: 'is-hot' }
                      : busy.includes(member.id)
                        ? { text: '在回话', tone: 'is-live' }
                        : { text: '空闲', tone: '' };
                  return (
                    <li key={member.id} className="person" data-member-id={member.id}>
                      <span className="seal" style={{ background: look.color }} aria-hidden="true">
                        {sealText(look.label)}
                      </span>
                      <span className="person-name">{look.label}</span>
                      <span className="person-end">
                        <em className={state.tone}>{state.text}</em>
                        <button
                          type="button"
                          className="icon-btn member-pause"
                          aria-label={isPaused ? `继续 ${look.label}` : `暂停 ${look.label} 这一轮`}
                          aria-pressed={isPaused}
                          title={isPaused ? '继续' : '暂停这一轮'}
                          onClick={() => toggleMemberPause(member.id, look.label)}
                        >
                          <Icon name={isPaused ? 'play' : 'pause'} small />
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </>
      )}
    </>
  );
}

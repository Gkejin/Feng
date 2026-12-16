/**
 * 左栏（界面架构重整：没有小组这一层，左栏直接列会话）。从上到下：
 * 搜索框；「会话」和「新建」（直接开新对话，不弹表单）；主会话（侧边会话挂在下面）；
 * 「派出会话」一组（按执行者筛）；「已归档」（恢复、永久删除）；「已接入的产品」（点一个开和它的新会话）。
 * 分组、排序、悬停那几行字在 sidebar-model.ts；这里只管状态和动作。
 */
import { useEffect, useRef, useState } from 'react';
import {
  FoldToggle,
  Icon,
  isQuestionCard,
  shownSessionId,
  useHost,
  useMissingMembers,
  whenText,
  type MessageMatch,
  type SessionView,
} from '@host';
import { ArchiveSection } from './ArchiveSection';
import { DispatchedSection } from './DispatchedSection';
import { useHoverTip } from './HoverTip';
import { ProductList } from './ProductList';
import { connectedProducts } from './products';
import { failureReason } from './send-failure';
import {
  jumpToSession,
  renameSession,
  searchSessions,
  startNewSession,
  useLookOf,
  usePendingCards,
  useUi,
  useWorkspace,
  useWorkspaceService,
} from './session';
import {
  archiveSessions,
  purgeArchivedSessions,
  restoreSessions,
  startSessionWith,
} from './session-actions';
import { SessionRow, type RowAction, type RowMember } from './SessionRow';
import {
  buildSidebar,
  executorOf,
  MAIN_VISIBLE,
  sessionTipLines,
  titleMatches,
} from './sidebar-model';
import { SidebarNotice, type SidebarNoticeState } from './SidebarNotice';
import { SidebarSearch } from './SidebarSearch';
import './sidebar.css';

const NEW_TIP = ['新对话（Ctrl+N）'];

export function SessionSidebar() {
  const data = useWorkspace();
  const host = useHost();
  const sessionNotice = useUi((store) => store.sessionNotice);
  const clearSessionNotice = useUi((store) => store.clearSessionNotice);
  const lookOf = useLookOf();
  const waitingCards = usePendingCards();
  const workspace = useWorkspaceService();
  const missing = useMissingMembers();
  /** 点左栏就回到对话：中栏开着的整页（任务中心、设置、记忆…）先收起，左栏一直在。 */
  const toChat = (): void => host.layout.show('center');

  const [keyword, setKeyword] = useState('');
  const [searchPending, setSearchPending] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [dispatchedOpen, setDispatchedOpen] = useState(false);
  const [executor, setExecutor] = useState('');
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [productsOpen, setProductsOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState('');
  const [archiveBusy, setArchiveBusy] = useState('');
  const [confirming, setConfirming] = useState<readonly SessionView[] | null>(null);
  const [starting, setStarting] = useState('');
  const [notice, setNotice] = useState<SidebarNoticeState>(null);
  const shownNoticeId = useRef<number | null>(null);
  const newTip = useHoverTip(NEW_TIP);

  const needle = keyword.trim();
  const now = Date.now();
  const current = data.newSessionPending ? '' : shownSessionId(data);
  const model = buildSidebar(data, executor);

  // 筛着的执行者已经没有派出会话了：放开筛选，别留一组空的。
  useEffect(() => {
    if (executor !== '' && !model.executors.includes(executor)) setExecutor('');
  }, [executor, model.executors]);

  // 恢复提示不自动消失；同一条只展示一次，用户关上后不被下一份状态带回来。
  useEffect(() => {
    const next = data.memberNotice;
    if (next === null || shownNoticeId.current === next.id) return;
    shownNoticeId.current = next.id;
    setNotice({ kind: 'resumed', text: next.text });
  }, [data.memberNotice]);

  const hot = new Set(waitingCards.map((card) => card.conversationId));
  // 问答卡等你回答（走查 99）：行上写「需要您的输入」，盖过「等你批准」。
  const askingInput = new Set(
    waitingCards.filter((card) => isQuestionCard(card)).map((card) => card.conversationId),
  );
  const asking = new Set(waitingCards.map((card) => card.memberId));
  const busyMembers = new Set(Object.values(data.running).flat());
  const titleOf = (sessionId: string): string =>
    data.sessions.find((session) => session.id === sessionId)?.title ?? '';
  const memberOf = (memberId: string): RowMember => {
    const look = lookOf(memberId);
    return { id: memberId, label: look.label, color: look.color };
  };
  const tipOf = (session: SessionView): readonly string[] =>
    sessionTipLines(session, {
      labelOf: (memberId) => lookOf(memberId).label,
      titleOf,
      whenOf: (at) => whenText(at, now),
    });
  const fail = (text: string, retry: () => void) => (error: unknown) =>
    setNotice({ kind: 'error', text: `${text}：${failureReason(error).text}`, retry });

  function open(sessionId: string): void {
    toChat();
    void jumpToSession(sessionId);
  }

  function onKeyword(value: string): void {
    setKeyword(value);
    setSearchError('');
    if (value.trim() === '') {
      setSearchPending(false);
      void searchSessions('');
      return;
    }
    setSearchPending(true);
    searchSessions(value)
      .catch((error: unknown) => setSearchError(failureReason(error).text))
      .finally(() => setSearchPending(false));
  }

  function archive(sessions: readonly SessionView[]): void {
    const ids = sessions.map((session) => session.id);
    if (ids.length === 0) return;
    const many = ids.length > 1;
    if (many) setBusy(`正在归档 ${ids.length} 个会话…`);
    void archiveSessions(ids)
      .finally(() => setBusy(''))
      .then((reopenId) => {
        setSelecting(false);
        setPicked(new Set());
        setNotice({
          kind: 'archived',
          text: many ? `已归档 ${ids.length} 个会话` : `已归档「${sessions[0]?.title ?? ''}」`,
          undoIds: ids,
          reopenId,
        });
      })
      .catch(
        fail(many ? `没能归档选中的 ${ids.length} 个会话` : '没能归档', () => archive(sessions)),
      );
  }

  function restore(sessions: readonly SessionView[], reopenId = ''): void {
    const ids = sessions.map((session) => session.id);
    if (ids.length === 0) return;
    if (ids.length > 1) setArchiveBusy(`正在恢复 ${ids.length} 个会话…`);
    void restoreSessions(ids, reopenId)
      .finally(() => setArchiveBusy(''))
      .then(() => {
        if (ids.length > 1) setNotice({ kind: 'done', text: `已恢复 ${ids.length} 个会话` });
        else setNotice(null);
      })
      .catch(fail('没能恢复', () => restore(sessions, reopenId)));
  }

  function purge(sessions: readonly SessionView[]): void {
    const ids = sessions.map((session) => session.id);
    setConfirming(null);
    if (ids.length === 0) return;
    setArchiveBusy(`正在永久删除 ${ids.length} 个会话…`);
    void purgeArchivedSessions(ids)
      .finally(() => setArchiveBusy(''))
      .then(() => setNotice({ kind: 'done', text: `已永久删除 ${ids.length} 个会话` }))
      .catch(fail('没能永久删除', () => purge(sessions)));
  }

  function rename(session: SessionView, title: string): void {
    void renameSession(session.id, title).catch(
      fail(`没能给「${session.title}」改名`, () => rename(session, title)),
    );
  }

  function togglePause(member: RowMember): void {
    const paused = data.memberPauses[member.id] !== undefined;
    const action = paused ? workspace.resumeMember : workspace.pauseMember;
    void action(member.id).catch(
      fail(`没能${paused ? '继续' : '暂停'}「${member.label}」`, () => togglePause(member)),
    );
  }

  function startWith(member: RowMember): void {
    setStarting(member.id);
    toChat();
    void startSessionWith(member.id)
      .finally(() => setStarting(''))
      .catch(fail(`没能和 ${member.label} 开新会话`, () => startWith(member)));
  }

  function liveRow(session: SessionView, nested = false) {
    const locked = (data.running[session.id] ?? []).length > 0;
    const status = askingInput.has(session.id)
      ? 'ask'
      : hot.has(session.id)
        ? 'hot'
        : locked
          ? 'live'
          : '';
    const who = executorOf(session, data.groups);
    const actions: readonly RowAction[] = [
      { id: 'archive', label: '归档', icon: 'file', run: () => archive([session]) },
    ];
    return (
      <SessionRow
        key={session.id}
        session={session}
        executor={who === '' ? null : memberOf(who)}
        current={session.id === current}
        status={status}
        nested={nested}
        tipLines={tipOf(session)}
        actions={actions}
        onOpen={() => open(session.id)}
        onRename={(title) => rename(session, title)}
        {...(selecting
          ? {
              pick: {
                checked: !locked && picked.has(session.id),
                disabled: locked,
                onToggle: () =>
                  setPicked((before) => {
                    const next = new Set(before);
                    if (next.has(session.id)) next.delete(session.id);
                    else next.add(session.id);
                    return next;
                  }),
              },
            }
          : {})}
      />
    );
  }

  function archivedRow(
    session: SessionView,
    pick: { readonly checked: boolean; readonly onToggle: () => void } | undefined,
  ) {
    const who = executorOf(session, data.groups);
    const actions: readonly RowAction[] = [
      { id: 'restore', label: '恢复', icon: 'undo', run: () => restore([session]) },
      {
        id: 'purge',
        label: '永久删除',
        icon: 'trash',
        danger: true,
        run: () => setConfirming([session]),
      },
    ];
    return (
      <SessionRow
        key={session.id}
        session={session}
        executor={who === '' ? null : memberOf(who)}
        current={session.id === current}
        status=""
        tipLines={tipOf(session)}
        actions={actions}
        onOpen={() => open(session.id)}
        {...(pick === undefined ? {} : { pick: { ...pick, disabled: false } })}
      />
    );
  }

  if (!data.ready) {
    return (
      <p className="side-empty side-loading" role="status">
        正在读取会话…
      </p>
    );
  }

  const searching = needle !== '';
  const mainRows = showAll || selecting ? model.main : model.main.slice(0, MAIN_VISIBLE);
  const selectable = model.main
    .flatMap((row) => [row.session, ...row.sides])
    .filter((session) => (data.running[session.id] ?? []).length === 0);
  const pickedHere = selectable.filter((session) => picked.has(session.id));
  const products = connectedProducts(data.availableMembers, missing).map((member) =>
    memberOf(member.id),
  );

  return (
    <>
      <label className="side-search">
        <Icon name="search" />
        <input
          type="search"
          aria-label="搜索会话和消息"
          placeholder="搜索会话和消息"
          value={keyword}
          onChange={(event) => onKeyword(event.target.value)}
        />
      </label>
      {searching ? (
        <SidebarSearch
          needle={needle}
          pending={searchPending}
          error={searchError}
          onRetry={() => onKeyword(keyword)}
          sessions={titleMatches(data, needle)}
          hits={data.messageMatches}
          titleOf={titleOf}
          onOpenSession={(sessionId) => {
            open(sessionId);
            onKeyword('');
          }}
          onOpenHit={(hit: MessageMatch) => {
            toChat();
            host.navigation.request('message', { sessionId: hit.sessionId, itemId: hit.messageId });
            onKeyword('');
          }}
        />
      ) : (
        <>
          <div className="side-sec">
            <span>会话</span>
            <button
              type="button"
              className="side-add"
              aria-label="新对话"
              aria-keyshortcuts="Control+N"
              {...newTip.props}
              onClick={() => {
                toChat();
                startNewSession();
              }}
            >
              <Icon name="plus" small />
              新建
            </button>
            {newTip.tip}
          </div>
          {busy !== '' ? (
            <p className="side-tools" role="status">
              {busy}
            </p>
          ) : selecting ? (
            <div className="side-tools" role="group" aria-label="勾选会话">
              <span className="side-tools-count">已选 {pickedHere.length} 个</span>
              <button
                type="button"
                className="link-btn"
                onClick={() =>
                  setPicked(
                    pickedHere.length === selectable.length
                      ? new Set()
                      : new Set(selectable.map((session) => session.id)),
                  )
                }
              >
                {pickedHere.length === selectable.length ? '全不选' : '全选'}
              </button>
              <button
                type="button"
                className="link-btn"
                disabled={pickedHere.length === 0}
                onClick={() => archive(pickedHere)}
              >
                归档选中的
              </button>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setSelecting(false);
                  setPicked(new Set());
                }}
              >
                取消
              </button>
            </div>
          ) : selectable.length > 1 ? (
            <div className="side-tools">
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
            </div>
          ) : null}
          <ul className="session-list" aria-label="会话列表">
            {data.newSessionPending && (
              <li>
                <div className="session-item is-new" aria-current="true">
                  <span className="session-avatar is-empty" aria-hidden="true" />
                  <span className="session-title">新对话</span>
                </div>
              </li>
            )}
            {mainRows.map((row) => [
              liveRow(row.session),
              ...row.sides.map((side) => liveRow(side, true)),
            ])}
            {!selecting && model.main.length > MAIN_VISIBLE && (
              <li>
                <FoldToggle
                  className="side-more"
                  open={showAll}
                  onToggle={() => setShowAll(!showAll)}
                  label={showAll ? '收起' : '其余会话'}
                  count={showAll ? undefined : model.main.length - MAIN_VISIBLE}
                />
              </li>
            )}
          </ul>
          {model.main.length === 0 && !data.newSessionPending && (
            <p className="side-empty">还没有会话，点「新建」开一个</p>
          )}
          <DispatchedSection
            open={dispatchedOpen}
            onToggle={() => setDispatchedOpen(!dispatchedOpen)}
            total={model.dispatchedTotal}
            sessions={model.dispatched}
            executors={model.executors.map(memberOf)}
            filter={executor}
            onFilter={setExecutor}
            renderRow={(session) => liveRow(session)}
          />
          <ArchiveSection
            open={archiveOpen || confirming !== null}
            onToggle={() => setArchiveOpen(!archiveOpen)}
            sessions={model.archived}
            busy={archiveBusy}
            confirming={confirming}
            onConfirmPurge={() => purge(confirming ?? [])}
            onCancelPurge={() => setConfirming(null)}
            onRestore={(sessions) => restore(sessions)}
            onAskPurge={(sessions) => setConfirming(sessions)}
            renderRow={archivedRow}
          />
          <ProductList
            open={productsOpen}
            onToggle={() => setProductsOpen(!productsOpen)}
            products={products}
            stateOf={(memberId) => ({
              paused: data.memberPauses[memberId] !== undefined,
              asking: asking.has(memberId),
              busy: busyMembers.has(memberId),
            })}
            starting={starting}
            onStart={startWith}
            onTogglePause={togglePause}
            onOpenPluginCenter={() => host.commands.run('shell.openPluginCenter')}
          />
          {sessionNotice !== '' && (
            <div className="notice-bar" role="status">
              <span className="notice-bar-text">{sessionNotice}</span>
              <button type="button" className="link-btn" onClick={clearSessionNotice}>
                关上
              </button>
            </div>
          )}
        </>
      )}
      <SidebarNotice
        notice={notice}
        onClose={() => setNotice(null)}
        onUndo={(ids, reopenId) => {
          setNotice(null);
          const sessions = data.sessions.filter((session) => ids.includes(session.id));
          restore(sessions, reopenId);
        }}
      />
    </>
  );
}

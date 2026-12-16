import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  asDict,
  createStore,
  EMPTY_TIMELINE,
  Icon,
  messageOf,
  RevealContext,
  serviceRef,
  Slot,
  text,
  useFocusTarget,
  useHost,
  useService,
  useStore,
  useVirtualizer,
  type MemberLook,
  type StoreApi,
} from '@host';
import { AppRow, AskRow, FoldRow, TurnRow, UserRow } from './Entries';
import { FirstChat, MAIN_CHAT_GROUP_NAME } from './FirstChat';
import {
  FOLLOW_DISTANCE,
  followAgain,
  keyIntent,
  onIntent,
  onScroll as followOnScroll,
  shouldFollow,
  showJumpToLatest,
  showOlderHint,
  START_FOLLOW,
  wheelIntent,
  type FollowIntent,
  type FollowState,
} from './follow-bottom';
import { buildEntries, findRow, foldRows, laterCounts, turnsOf, type Entry } from './grouping';
import { useWorkspace, useWorkspaceService } from './workspace';

const NO_MEMBERS: readonly string[] = [];

/**
 * 任务中心的状态条（挂在本时间线末尾的插槽里）有件刚交回时记的一笔；任务中心没装就是空的。
 * 只按宿主服务的名字和形状取，不引任务中心插件的代码。
 */
interface ProgressNews {
  readonly seq: number;
  readonly sessionId: string;
}
const PROGRESS_NEWS = serviceRef<{ readonly store: StoreApi<ProgressNews> }>(
  'task-board.progress-news',
);
const NO_PROGRESS_NEWS = createStore<ProgressNews>(() => ({ seq: 0, sessionId: '' }));
/** 离顶部这么近就去要更早的一页。 */
const LOAD_DISTANCE = 240;

/** S25：跳转用的条目编号；一轮有多段时取第一段能定位的，并排的几轮取第一轮的。 */
function entryId(entry: Entry): string {
  if (entry.kind === 'user' || entry.kind === 'app') return entry.item.id;
  const turn = turnsOf(entry)[0];
  if (turn === undefined) return '';
  const block = turn.blocks.find((item) => 'item' in item);
  return block !== undefined && 'item' in block ? block.item.id : (turn.usage?.id ?? '');
}

/** S25：一轮里任何一段命中都算跳到那一条；并排的几轮任何一轮命中都算。 */
function matchesEntry(entry: Entry, itemId: string): boolean {
  if (entry.kind === 'user' || entry.kind === 'app') return entry.item.id === itemId;
  return turnsOf(entry).some(
    (turn) =>
      turn.blocks.some(
        (block) =>
          ('item' in block && block.item.id === itemId) ||
          (block.kind === 'thought' && block.items.some((item) => item.id === itemId)),
      ) || turn.usage?.id === itemId,
  );
}

function hasPlan(entry: Entry, taskId: string): boolean {
  return turnsOf(entry).some((turn) =>
    turn.blocks.some(
      (block) =>
        block.kind === 'work' &&
        block.plan !== null &&
        text(asDict(block.plan.detail)['taskId']) === taskId,
    ),
  );
}

function hasApproval(entry: Entry, approvalId: string): boolean {
  return turnsOf(entry).some((turn) =>
    turn.blocks.some(
      (block) =>
        block.kind === 'work' &&
        block.steps.some((step) => text(step.detail['approvalId']) === approvalId),
    ),
  );
}

/**
 * 群聊时间线：最近 30 条先到，往上翻按游标再要 30 条；只渲染看得见的几行（虚拟滚动），
 * 长对话也不卡。停在底部时新回复跟着滚；往上翻过就停在原处、给「回到最新」（判断在 follow-bottom.ts）；
 * 往前补的消息进来后，眼前那一行不跳。后两条用虚拟列表自带的聊天读法（anchorTo: 'end'），
 * 它在同一帧里改位置和量高度，不会互相抢；跟不跟随由我们按人的动作开关，不只看离底多远。
 */
export function Timeline({
  sessionId,
  lookOf,
  noMembers = false,
}: {
  sessionId: string;
  lookOf: (memberId: string) => MemberLook;
  noMembers?: boolean;
}) {
  const timeline = useWorkspace((store) => store.timelines[sessionId] ?? EMPTY_TIMELINE);
  const running = useWorkspace((store) => store.running[sessionId] ?? NO_MEMBERS);
  // 第一次打开自动建的「主对话」里，空对话给示例问题；别的群照旧只说一句、给一个去处。
  const mainChat = useWorkspace(
    (store) =>
      store.groups.find((group) => group.id === store.activeGroupId)?.name === MAIN_CHAT_GROUP_NAME,
  );
  const ws = useWorkspaceService();
  const host = useHost();
  const [focusApprovalId, clearFocus] = useFocusTarget('approval:');
  const [focusPlanTask, clearPlanFocus] = useFocusTarget('plan:');
  const [focusMessage, clearMessage] = useFocusTarget('message:');
  const [testFocus, setTestFocus] = useState('');
  const [forced, setForced] = useState('');
  const [olderError, setOlderError] = useState('');
  const [hasNew, setHasNew] = useState(false);
  // 跟不跟着到底：判断用 ref（滚动事件里随时读），要重画的只有「跟 / 不跟」这一位。
  const follow = useRef<FollowState>(START_FOLLOW);
  const [following, setFollowing] = useState(true);
  const applyFollow = useCallback((next: FollowState): void => {
    follow.current = next;
    setFollowing(next.following);
  }, []);
  const createdAt = useWorkspace(
    (store) => store.sessions.find((session) => session.id === sessionId)?.createdAt ?? 0,
  );
  const entries = useMemo(
    () => buildEntries(timeline.items, createdAt),
    [timeline.items, createdAt],
  );
  // 「回到这句之前」收起的那几段默认折成一行，点「展开看」才铺开
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const rows = useMemo(() => foldRows(entries, opened), [entries, opened]);
  const later = useMemo(() => laterCounts(entries), [entries]);
  const toggleFold = useCallback((key: string): void => {
    setOpened((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);
  // 要跳到的那条在收着的一段里：先把那段展开，展开后下一轮再滚过去
  const openFold = useCallback((key: string): void => {
    setOpened((current) => (current.has(key) ? current : new Set(current).add(key)));
  }, []);
  const liveKeys = useMemo(() => {
    // 还在回话的成员，算它最后那一轮是「活的」：执行条走表、出「停止」。
    const keys = new Set<string>();
    const waiting = new Set(running);
    for (let index = entries.length - 1; index >= 0 && waiting.size > 0; index -= 1) {
      const entry = entries[index];
      if (entry === undefined) continue;
      for (const turn of turnsOf(entry)) {
        if (waiting.has(turn.memberId)) {
          keys.add(turn.key);
          waiting.delete(turn.memberId);
        }
      }
    }
    return keys;
  }, [entries, running]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const itemKey = useCallback((index: number) => rows[index]?.key ?? index, [rows]);
  // 顶上那条提示单独占一块位置，别压住第一条消息：有提示时把列表起始留够。
  // 翻到头不再挂「已经到最早的消息了」（走查第 8 条）：第一条消息就在顶上，用不着再说。
  const showOlder = showOlderHint(timeline.hasMore);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 96,
    getItemKey: itemKey,
    overscan: 6,
    paddingStart: showOlder ? 48 : 16,
    paddingEnd: 16,
    anchorTo: 'end',
    // 往上翻着时新内容进来不跟、量行高也不往底部贴（走查第 68 条）。
    followOnAppend: following,
    scrollEndThreshold: following ? FOLLOW_DISTANCE : 0,
  });

  const onStop = useCallback(() => {
    void ws.stop(sessionId);
  }, [ws, sessionId]);

  const loadOlder = useCallback((): void => {
    if (!timeline.hasMore) return;
    setOlderError('');
    void ws
      .loadOlder(sessionId)
      .catch((failure: unknown) => setOlderError('没能加载更早的消息：' + messageOf(failure)));
  }, [ws, sessionId, timeline.hasMore]);
  const onScroll = (): void => {
    const element = scrollRef.current;
    if (element === null) return;
    const next = followOnScroll(follow.current, element);
    if (next !== follow.current) applyFollow(next);
    if (next.following) setHasNew(false);
    if (element.scrollTop < LOAD_DISTANCE && timeline.hasMore && !timeline.loadingOlder) {
      loadOlder();
    }
  };
  // 滚轮、按键往上：马上不跟，并收掉还在对位的「滚到底」，免得几秒后又被拉回底部（走查第 68 条）。
  const intend = (intent: FollowIntent): void => {
    if (intent !== 'up') return;
    virtualizer.cancelScroll();
    const next = onIntent(follow.current, intent);
    if (next !== follow.current) applyFollow(next);
  };
  // 回到底部并接着跟：打开对话、自己刚发一句、点「回到最新」。
  const toLatest = useCallback((): void => {
    virtualizer.scrollToEnd();
    const element = scrollRef.current;
    applyFollow(
      element === null
        ? START_FOLLOW
        : followAgain({
            scrollHeight: element.scrollHeight,
            clientHeight: element.clientHeight,
            scrollTop: Math.max(0, element.scrollHeight - element.clientHeight),
          }),
    );
    setHasNew(false);
  }, [virtualizer, applyFollow]);

  // 打开对话从最新的看起；自己刚发出一句（含拒绝时写的理由），不管翻到哪都回到底部看它和接下来的回复。
  // 每个对话一个时间线（ChatSheet 按对话给 key），换对话会重新挂载，这两件事各自从头算。
  const started = useRef(false);
  const lastKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    const last = entries[entries.length - 1];
    if (last === undefined) {
      return;
    }
    const sentByMe = started.current && last.kind === 'user' && last.key !== lastKey.current;
    lastKey.current = last.key;
    if (!started.current || sentByMe) {
      started.current = true;
      toLatest();
    }
  }, [entries, toLatest]);

  // 最近这一页填不满一屏时没法往上翻，也就触发不了往前补：直接再要一页，直到填满或没有更早的。
  // 要失败过就停：不然翻页状态一放开又自动再要，没连上时一直重发。
  const totalSize = virtualizer.getTotalSize();
  useEffect(() => {
    const element = scrollRef.current;
    if (
      element !== null &&
      olderError === '' &&
      timeline.hasMore &&
      element.scrollHeight <= element.clientHeight
    ) {
      loadOlder();
    }
  }, [ws, sessionId, timeline.hasMore, timeline.loadingOlder, totalSize, loadOlder, olderError]);

  // 跟着到底时内容变了（新消息、正在回的那条变长、执行条展开）还没贴着底：补一下滚到底。
  // 往上翻着时不动；虚拟列表自己贴底的那几种情况这里量到已经在底，不重复滚。
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element !== null && shouldFollow(follow.current, element)) {
      virtualizer.scrollToEnd();
    }
  }, [totalSize, entries, virtualizer]);

  // 新回复进来但人已经往上翻过：只在「回到最新」上标一下有新内容，不抢滚动位置。
  const countRef = useRef(entries.length);
  useEffect(() => {
    if (entries.length > countRef.current && !follow.current.following) setHasNew(true);
    countRef.current = entries.length;
  }, [entries.length]);

  // 末尾任务状态条里有件刚交回、人又翻上去了：同样只出胶囊。只认同一份服务里这段对话的笔数往上加。
  const progressNews = useService(PROGRESS_NEWS)?.store ?? NO_PROGRESS_NEWS;
  const newsSeq = useStore(progressNews, (news) => (news.sessionId === sessionId ? news.seq : -1));
  const newsRef = useRef({ store: progressNews, seq: newsSeq });
  useEffect(() => {
    const last = newsRef.current;
    if (last.store === progressNews && newsSeq > last.seq && !follow.current.following) {
      setHasNew(true);
    }
    newsRef.current = { store: progressNews, seq: newsSeq };
  }, [progressNews, newsSeq]);

  // S25 一键跳转：目标不在已加载页就连续往前翻，翻到头仍没有就给「这条消息已不在了」。
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    // e2e 用这个入口造时间线状态；线上事件不会发这个自定义消息。
    const onTest = (event: Event): void => {
      const detail = (event as CustomEvent<{ state: string; sessionId?: string; itemId?: string }>)
        .detail;
      if (detail === undefined) return;
      if (detail.state === 'older-error') setOlderError('没能加载更早的消息：风没回应');
      if (detail.state === 'new-capsule') setHasNew(true);
      if (detail.state === 'message-missing') setMissing(true);
      if (detail.state === 'focus') setTestFocus(detail.sessionId + ':' + detail.itemId);
      if (detail.state === 'skeleton' || detail.state === 'empty-primary') setForced(detail.state);
      if (detail.state === 'clear') {
        setOlderError('');
        setHasNew(false);
        setMissing(false);
        setForced('');
        setTestFocus('');
      }
    };
    if (typeof window !== 'undefined') window.addEventListener('s25-timeline-test', onTest);
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener('s25-timeline-test', onTest);
    };
  }, []);
  useEffect(() => {
    const target = testFocus !== '' ? testFocus : focusMessage;
    if (target === '' || !timeline.loaded) return;
    const separator = target.indexOf(':');
    const targetSession = target.slice(0, separator);
    const itemId = target.slice(separator + 1);
    if (targetSession !== sessionId) return;
    const found = findRow(rows, (entry) => matchesEntry(entry, itemId));
    if (found?.kind === 'fold') {
      openFold(found.key);
      return;
    }
    if (found !== null) {
      const index = found.index;
      setMissing(false);
      virtualizer.scrollToIndex(index, { align: 'center' });
      window.setTimeout(() => {
        document
          .querySelector('[data-index="' + String(index) + '"]')
          ?.classList.add('is-revealed');
        clearMessage();
      }, 120);
      return;
    }
    if (timeline.hasMore && !timeline.loadingOlder) {
      loadOlder();
      return;
    }
    setMissing(true);
    clearMessage();
  }, [
    focusMessage,
    testFocus,
    rows,
    sessionId,
    timeline.loaded,
    timeline.hasMore,
    timeline.loadingOlder,
    virtualizer,
    clearMessage,
    loadOlder,
    openFold,
  ]);

  // 展开执行条、某一步的证据或思考时：先让虚拟列表记下这一行的新高度（贴着底时它顺势跟到底），
  // 再把展开的内容滚到看得见。
  const reveal = useCallback(
    (element: HTMLElement) => {
      const row = element.closest<HTMLElement>('.flow-row');
      if (row !== null) {
        virtualizer.measureElement(row);
      }
      element.scrollIntoView({ block: 'nearest' });
    },
    [virtualizer],
  );

  // 从任务中心点过来：滚到那张签条，焦点落在「不允许」上（安全的那个动作）。
  useEffect(() => {
    if (focusApprovalId === '' || !timeline.loaded) {
      return;
    }
    const found = findRow(rows, (entry) => hasApproval(entry, focusApprovalId));
    if (found?.kind === 'fold') {
      openFold(found.key);
      return;
    }
    if (found === null) {
      clearFocus();
      return;
    }
    virtualizer.scrollToIndex(found.index, { align: 'center' });
    const timer = window.setTimeout(() => {
      const slip = document.getElementById(`slip-${focusApprovalId}`);
      slip?.querySelector<HTMLButtonElement>('[data-safe-action]')?.focus();
      clearFocus();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [focusApprovalId, rows, timeline.loaded, virtualizer, clearFocus, openFold]);

  // 从右栏的计划条目点过来：滚到那张计划卡，焦点给「接着改」。
  useEffect(() => {
    if (focusPlanTask === '' || !timeline.loaded) {
      return;
    }
    const found = findRow(rows, (entry) => hasPlan(entry, focusPlanTask));
    if (found?.kind === 'fold') {
      openFold(found.key);
      return;
    }
    if (found === null) {
      clearPlanFocus();
      return;
    }
    virtualizer.scrollToIndex(found.index, { align: 'center' });
    const timer = window.setTimeout(() => {
      document
        .getElementById(`plan-${focusPlanTask}`)
        ?.querySelector<HTMLButtonElement>('[data-safe-action]')
        ?.focus();
      clearPlanFocus();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [focusPlanTask, rows, timeline.loaded, virtualizer, clearPlanFocus, openFold]);

  return (
    <RevealContext.Provider value={reveal}>
      <div
        ref={scrollRef}
        className="flow"
        role="log"
        aria-label="对话消息"
        aria-live="off"
        onScroll={onScroll}
        onWheel={(event) => intend(wheelIntent(event.deltaY))}
        onKeyDown={(event) => {
          // 改这句的输入框里按上下键是挪光标，不算翻消息
          const target = event.target as HTMLElement;
          if (target.closest('textarea, input, [contenteditable="true"]') !== null) return;
          intend(keyIntent(event.key, event.shiftKey));
        }}
      >
        {olderError !== '' && (
          <div className="flow-banner" role="alert" data-kind="older-banner">
            {olderError}{' '}
            <button type="button" className="link-btn" onClick={loadOlder}>
              重试
            </button>
          </div>
        )}
        {showOlder && forced === '' && (
          <div className="flow-older" aria-live="polite">
            <span>{timeline.loadingOlder ? '正在往前翻…' : '往上翻，看更早的消息'}</span>
          </div>
        )}
        {missing && (
          <div className="flow-banner" role="alert" data-kind="message-missing">
            这条消息已不在了{' '}
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setMissing(false);
                toLatest();
              }}
            >
              回到最新消息
            </button>
          </div>
        )}
        {forced === 'skeleton' && (
          <div data-kind="flow-skeleton" aria-label="正在读取对话">
            <div className="flow-skeleton" />
            <div className="flow-skeleton" />
            <div className="flow-skeleton" />
          </div>
        )}
        {forced === 'empty-primary' && (
          <div className="flow-empty">
            <p className="flow-empty-title">这个帮手小组还没有消息</p>
            <p className="flow-hint">说一句要做什么，成员会在这里回话</p>
            <button
              type="button"
              className="btn btn-primary"
              data-kind="empty-primary"
              onClick={() =>
                document.querySelector<HTMLTextAreaElement>('.composer-field')?.focus()
              }
            >
              说一句要做什么
            </button>
          </div>
        )}
        {forced === '' &&
          (!timeline.loaded && entries.length === 0 ? (
            <div data-kind="flow-skeleton" aria-label="正在读取对话">
              <div className="flow-skeleton" />
              <div className="flow-skeleton" />
              <div className="flow-skeleton" />
            </div>
          ) : entries.length === 0 && noMembers ? (
            <div className="sheet-empty">
              <h2 className="sheet-empty-title">这个帮手小组还没有成员</h2>
              <p className="flow-hint">把要一起干活的成员拉进来，就能在这里跟他们说话。</p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => host.commands.run('groups.openSettings')}
              >
                <Icon name="users" small />
                去加成员
              </button>
            </div>
          ) : entries.length === 0 && mainChat ? (
            <FirstChat sessionId={sessionId} />
          ) : entries.length === 0 ? (
            <div className="flow-empty">
              <p className="flow-empty-title">这个帮手小组还没有消息</p>
              <p className="flow-hint">说一句要做什么，成员会在这里回话</p>
              <button
                type="button"
                className="btn btn-primary"
                data-kind="empty-primary"
                onClick={() =>
                  document.querySelector<HTMLTextAreaElement>('.composer-field')?.focus()
                }
              >
                说一句要做什么
              </button>
            </div>
          ) : (
            <div className="flow-list" style={{ height: totalSize }}>
              {virtualizer.getVirtualItems().map((virtualRow) => {
                const row = rows[virtualRow.index];
                if (row === undefined) {
                  return null;
                }
                if (row.kind === 'fold') {
                  return (
                    <div
                      key={virtualRow.key}
                      ref={virtualizer.measureElement}
                      data-index={virtualRow.index}
                      data-message-id={row.messageId}
                      className="flow-row"
                      style={{ transform: `translateY(${virtualRow.start}px)` }}
                    >
                      <FoldRow
                        messageId={row.messageId}
                        at={row.at}
                        count={row.entries.length}
                        open={row.open}
                        onToggle={() => toggleFold(row.key)}
                      />
                    </div>
                  );
                }
                const entry = row.entry;
                return (
                  <div
                    key={virtualRow.key}
                    ref={virtualizer.measureElement}
                    data-index={virtualRow.index}
                    data-message-id={entryId(entry)}
                    className={row.rewound ? 'flow-row is-rewound' : 'flow-row'}
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    {entry.kind === 'user' ? (
                      <UserRow
                        entry={entry}
                        lookOf={lookOf}
                        rewound={row.rewound}
                        laterCount={later.get(entry.key) ?? 0}
                        running={running.length > 0}
                        onStop={onStop}
                      />
                    ) : entry.kind === 'app' ? (
                      <AppRow entry={entry} lookOf={lookOf} />
                    ) : entry.kind === 'ask' ? (
                      <AskRow entry={entry} liveKeys={liveKeys} lookOf={lookOf} onStop={onStop} />
                    ) : (
                      <TurnRow
                        entry={entry}
                        live={liveKeys.has(entry.key)}
                        look={lookOf(entry.memberId)}
                        lookOf={lookOf}
                        onStop={onStop}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        {/* 往上翻着时给「回到最新」（走查第 68 条）；下面来了新内容就在按钮上点一个小点。 */}
        {showJumpToLatest({ following, lastTop: 0 }, hasNew, entries.length > 0) && (
          <button
            type="button"
            className={'flow-new' + (hasNew ? ' has-new' : '')}
            data-kind="jump-latest"
            aria-label={hasNew ? '回到最新，下面有新内容' : '回到最新'}
            onClick={toLatest}
          >
            {hasNew && <span className="flow-new-dot" aria-hidden="true" />}
            回到最新
            <Icon name="arrowDown" small />
          </button>
        )}
        <Slot name="timeline.decision" />
        <Slot name="timeline.footer" />
      </div>
    </RevealContext.Provider>
  );
}

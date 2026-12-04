import { useEffect, useRef, useState } from 'react';
import {
  APPROVALS,
  dayLabel,
  Dialog,
  decidedCards,
  EMPTY_APPROVALS_STORE,
  EMPTY_WORKSPACE_STORE,
  messageOf,
  pendingCards,
  pendingPlans,
  useFocusTarget,
  useHost,
  useMemberLook,
  useService,
  useStore,
  WORKSPACE,
  type ApprovalCard,
  type Badge,
  type PlanCardData,
} from '@host';
import { DecisionCard } from './DecisionCard';
import { NewTaskComposer } from './NewTaskComposer';
import { CenterDetail } from './CenterDetail';
import { type RowKit } from './CenterRows';
import {
  QueueSection,
  ReportPanel,
  ReviewSection,
  StuckSection,
  WaitingSection,
} from './CenterSections';
import { RunningSection, type LiveReply } from './CenterRunning';
import { FinishedSection } from './CenterFinished';
import { reopenTask } from './center-actions';
import {
  doerName,
  isFinishedTask,
  movedLabel,
  needsUser,
  sectionOf,
  UNDO_MS,
  type SectionKey,
} from './center-view';
import { useTaskBoard, type CenterTaskItem, type DecisionItem, type TaskItem } from './session';

/** 抽屉条、竖条上的件数：等你处理那组有多少件。 */
export function useWaitingBadge(): Badge {
  const board = useTaskBoard();
  const approvals = useStore(useService(APPROVALS)?.store ?? EMPTY_APPROVALS_STORE);
  const waiting =
    pendingCards(approvals).length +
    pendingPlans(approvals).length +
    board.decisions.filter((item) => item.status === 'open').length +
    board.center.tasks.filter((task) => !task.container && !isFinishedTask(task) && needsUser(task))
      .length;
  return { count: waiting, label: `等你处理，${String(waiting)} 件` };
}

/** 「做了多久」「多久前」每分钟走一次，不靠重发数据刷新。 */
function useMinuteNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** 等多久还没收到第一份状态就算没读出来。 */
const LOAD_WAIT_MS = 15_000;
/** 「已发」那句停多久。 */
const SENT_NOTE_MS = 10_000;

interface Undo {
  readonly taskId: string;
  readonly title: string;
}

/** 取消后的撤销条：停在栏底 10 秒，鼠标停着不走，进度条显示还剩多久；过了期去已结束里「重新打开」。 */
function UndoToast({
  undo,
  onUndo,
  onDone,
}: {
  readonly undo: Undo;
  readonly onUndo: () => void;
  readonly onDone: () => void;
}) {
  const left = useRef(UNDO_MS);
  const startedAt = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  // 上层每次重画都会给新的 onDone：放进 ref，计时只跟着「是哪一件」走，状态推送不会把倒计时清零。
  const done = useRef(onDone);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    left.current = UNDO_MS;
    startedAt.current = Date.now();
    timer.current = window.setTimeout(() => done.current(), UNDO_MS);
    return () => window.clearTimeout(timer.current);
  }, [undo.taskId]);
  function hold(): void {
    if (paused) return;
    window.clearTimeout(timer.current);
    left.current = Math.max(0, left.current - (Date.now() - startedAt.current));
    setPaused(true);
  }
  function release(): void {
    if (!paused) return;
    startedAt.current = Date.now();
    timer.current = window.setTimeout(() => done.current(), left.current);
    setPaused(false);
  }
  return (
    <div
      className="tc-undo"
      role="status"
      onMouseEnter={hold}
      onMouseLeave={release}
      onFocus={hold}
      onBlur={release}
    >
      <span className="tc-undo-text">已取消《{undo.title}》</span>
      <button type="button" className="tc-action" onClick={onUndo}>
        撤销
      </button>
      <span
        key={undo.taskId}
        className={paused ? 'tc-undo-fuse is-paused' : 'tc-undo-fuse'}
        style={{ animationDuration: `${String(UNDO_MS)}ms` }}
        aria-hidden="true"
      />
    </div>
  );
}

/**
 * 右栏任务中心：等你处理、卡住、进行中（按成员分组）、排队中、待验收、已结束，自上而下。
 * 展开着的那件换了组时原地标一句、收起后再挪，按钮不会在鼠标底下换成别的件。
 */
export function TaskBoard() {
  const host = useHost();
  const board = useTaskBoard();
  const { center } = board;
  const approvals = useStore(useService(APPROVALS)?.store ?? EMPTY_APPROVALS_STORE);
  const workspaceService = useService(WORKSPACE);
  const workspace = useStore(workspaceService?.store ?? EMPTY_WORKSPACE_STORE);
  const lookOf = useMemberLook(workspaceService);
  const now = useMinuteNow();
  const boardRef = useRef<HTMLDivElement | null>(null);
  const [focusTarget, focusDone] = useFocusTarget('task-board:');
  const [open, setOpen] = useState<{ id: string; section: SectionKey; index: number } | null>(null);
  const [dialogDecision, setDialogDecision] = useState('');
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState({ title: '', goal: '' });
  const [sent, setSent] = useState('');
  const sentTimer = useRef<number | undefined>(undefined);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [note, setNote] = useState('');
  const [toggling, setToggling] = useState(false);
  const [slow, setSlow] = useState(false);
  const [retry, setRetry] = useState(0);

  // 命令面板的「任务中心」把焦点落到整块上：宽档右栏本来就在，这一步就是它的可见反应。
  useEffect(() => {
    if (focusTarget !== 'top') return;
    boardRef.current?.focus();
    focusDone();
  }, [focusTarget, focusDone]);

  // 打开时、切回窗口时主动要一次最新状态。
  useEffect(() => {
    const refresh = (): void => {
      host.backend.command({ op: 'state' }).catch(() => undefined);
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [host]);

  // 15 秒还没收到第一份状态：说没读出来，给「重新读取」。
  useEffect(() => {
    if (board.loaded) return undefined;
    const timer = window.setTimeout(() => setSlow(true), LOAD_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [board.loaded, retry]);

  useEffect(() => () => window.clearTimeout(sentTimer.current), []);

  const labelOf = (memberId: string): string => lookOf(memberId).label;
  const nameOf = (memberId: string): string => doerName(memberId, labelOf);
  const sessionIds = new Set(
    workspace.sessions.filter((session) => session.deletedAt === undefined).map((s) => s.id),
  );
  const sessionOf = (task: CenterTaskItem): string => {
    const id = task.claimSessionId || task.lastSessionId;
    return id !== '' && sessionIds.has(id) ? id : '';
  };
  const groupName = (groupId: string): string =>
    workspace.groups.find((group) => group.id === groupId)?.name ?? '';

  // 按真状态分组；展开着的那件换了组时留在原组原位置，标一句它现在怎样了。
  const lists: Record<SectionKey, CenterTaskItem[]> = {
    user: [],
    stuck: [],
    running: [],
    queued: [],
    review: [],
    finished: [],
    hidden: [],
  };
  for (const task of center.tasks) lists[sectionOf(task)].push(task);
  lists.running.sort((a, b) => a.claimedAt - b.claimedAt);
  const tags = new Map<string, string>();
  const pinned = open === null ? undefined : center.tasks.find((task) => task.id === open.id);
  if (
    open !== null &&
    pinned !== undefined &&
    open.section !== 'hidden' &&
    open.section !== 'finished'
  ) {
    const actual = sectionOf(pinned);
    if (actual !== open.section) {
      lists[actual] = lists[actual].filter((task) => task.id !== pinned.id);
      const target = lists[open.section];
      target.splice(Math.min(open.index, target.length), 0, pinned);
      tags.set(pinned.id, movedLabel(pinned, actual));
    }
  }

  // 旧派活记录：任务中心里有同编号的就不重复列。
  const centerIds = new Set(center.tasks.map((task) => task.id));
  const openDecisions = board.decisions.filter((item) => item.status === 'open');
  const decisionTasks = new Set(openDecisions.map((item) => item.taskId));
  const oldOnly = board.tasks.filter((task) => !centerIds.has(task.id));
  const oldRunning = oldOnly.filter((task) => task.status === 'running');
  const oldQueued = oldOnly.filter(
    (task) => task.status === 'queued' && task.sessionIds.length > 0 && !decisionTasks.has(task.id),
  );
  const oldFailed = oldOnly.filter(
    (task) =>
      task.status === 'failed' || (task.status === 'queued' && task.sessionIds.length === 0),
  );
  const claimedSessions = new Set(center.tasks.map((task) => task.claimSessionId));
  const live: LiveReply[] = workspace.sessions.flatMap((session) =>
    claimedSessions.has(session.id)
      ? []
      : (workspace.running[session.id] ?? []).map((memberId) => ({
          sessionId: session.id,
          memberId,
          title: session.title || groupName(session.groupId) || '对话',
          groupName: groupName(session.groupId),
        })),
  );

  const plans = pendingPlans(approvals);
  const cards = pendingCards(approvals);
  const decided = decidedCards(approvals);
  const runningCount = lists.running.length + oldRunning.length + live.length;
  const queuedCount = lists.queued.length + oldQueued.length;
  const why =
    runningCount > 0 || queuedCount === 0
      ? ''
      : workspace.allPaused
        ? '没开动：底栏全部暂停开着'
        : center.paused
          ? '没开动：自动派给成员关着'
          : lists.queued.length > 0 && lists.queued.every((task) => task.needsSplit)
            ? '没开动：排队的都在等主助手补步骤'
            : '没开动：派活程序还没派出';
  const isEmpty =
    board.loaded &&
    center.tasks.length === 0 &&
    board.tasks.length === 0 &&
    plans.length + cards.length + openDecisions.length + decided.length + live.length === 0 &&
    center.finishedTotal <= 0;

  function jumpSession(sessionId: string): void {
    if (sessionId !== '') host.navigation.request('session', { sessionId });
    host.layout.show('center');
  }
  function jumpCard(card: ApprovalCard): void {
    host.navigation.request('session', { sessionId: card.conversationId });
    host.focus.request(`approval:${card.approvalId}`);
    host.layout.show('center');
  }
  function jumpPlan(plan: PlanCardData): void {
    host.focus.request(`plan:${plan.taskId}`);
    host.layout.show('center');
  }
  const oldTaskOf = (taskId: string): TaskItem | undefined =>
    board.tasks.find((task) => task.id === taskId);
  function jumpDecision(decision: DecisionItem): void {
    const sessionId = oldTaskOf(decision.taskId)?.sessionIds[0] ?? '';
    if (sessionId !== '') {
      jumpSession(sessionId);
      return;
    }
    setDialogDecision(decision.id);
  }
  function decisionMember(decision: DecisionItem): string {
    const task = oldTaskOf(decision.taskId);
    return nameOf(task === undefined ? '' : task.memberId || (task.memberIds[0] ?? ''));
  }

  function togglePause(): void {
    setToggling(true);
    setNote('');
    host.backend
      .command({ op: 'center', action: center.paused ? 'resume' : 'pause' })
      .catch((error: unknown) => setNote(`没改成：${messageOf(error)}`))
      .finally(() => setToggling(false));
  }
  function onCreated(id: string, title: string): void {
    setComposing(false);
    setSent(
      center.paused
        ? `已记下《${title}》，打开自动派给成员才会开始`
        : `已发《${title}》，主助手补全步骤后派出`,
    );
    window.clearTimeout(sentTimer.current);
    sentTimer.current = window.setTimeout(() => setSent(''), SENT_NOTE_MS);
    if (id === '') return;
    setOpen({ id, section: 'hidden', index: 0 });
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        boardRef.current
          ?.querySelector(`[data-task-id="${id}"]`)
          ?.scrollIntoView({ block: 'nearest' });
      });
    });
  }
  function undoCancel(target: Undo): void {
    setUndo(null);
    void reopenTask(host, target.taskId).then((result) => {
      if (!result.ok) setNote(`没撤销成：${result.reason}。去已结束里点「重新打开」`);
    });
  }

  const kit: RowKit = {
    now,
    openId: open?.id ?? '',
    toggle: (task, section, index) =>
      setOpen((current) => (current?.id === task.id ? null : { id: task.id, section, index })),
    tagOf: (taskId) => tags.get(taskId) ?? '',
    detail: (task, rowText) => (
      <CenterDetail
        task={task}
        section={sectionOf(task)}
        rowText={rowText}
        now={now}
        events={center.events}
        nameOf={nameOf}
        sessionOf={sessionOf}
        onOpenSession={jumpSession}
        onCancelled={(cancelled) => setUndo({ taskId: cancelled.id, title: cancelled.title })}
      />
    ),
  };

  const pausedBy =
    center.pausedBy === 'user' ? '你' : center.pausedBy === 'scheduler' ? '主助手' : '';
  const pausedWhen = center.pausedAt > 0 ? dayLabel(center.pausedAt, now) : '';
  const pausedWho = [pausedBy, pausedWhen].filter((part) => part !== '').join(' ');

  return (
    <div className="tc" ref={boardRef} tabIndex={-1}>
      <h2 className="side-head tc-title">
        <span>任务中心</span>
        <button
          type="button"
          className="tc-new"
          aria-expanded={composing}
          onClick={() => setComposing(!composing)}
        >
          新任务
        </button>
      </h2>
      {workspace.allPaused ? (
        <p className="tc-switch">底栏全部暂停开着，成员都停着</p>
      ) : (
        <p className="tc-switch">
          <span>
            自动派给成员：{center.paused ? '关' : '开'}
            {center.paused && pausedWho !== '' ? ` · ${pausedWho} 关的` : ''}
          </span>
          <button
            type="button"
            className="tc-action"
            aria-busy={toggling}
            disabled={toggling || !board.loaded}
            onClick={togglePause}
          >
            {center.paused ? '打开' : '关掉'}
          </button>
        </p>
      )}
      {center.schedulerAway && (
        <p className="tc-note">主助手不在：在做的照做，交回的等它回来验收</p>
      )}
      {center.storeProblem !== '' && <p className="tc-note is-warn">{center.storeProblem}</p>}
      {note !== '' && (
        <p className="tc-note is-warn" role="alert">
          {note}
        </p>
      )}
      {sent !== '' && (
        <p className="tc-note is-ok" role="status">
          {sent}
        </p>
      )}
      {composing && (
        <NewTaskComposer
          draft={draft}
          onDraft={setDraft}
          onClose={() => setComposing(false)}
          onCreated={onCreated}
        />
      )}

      {!board.loaded ? (
        slow ? (
          <div className="tc-loading">
            <p>任务中心没读出来</p>
            <button
              type="button"
              className="tc-action"
              onClick={() => {
                setSlow(false);
                setRetry(retry + 1);
                host.backend.command({ op: 'state' }).catch((error: unknown) => {
                  host.log.error('任务中心重新读取没发出去', error);
                });
              }}
            >
              重新读取
            </button>
          </div>
        ) : (
          <p className="tc-loading">正在读取任务中心…</p>
        )
      ) : isEmpty ? (
        <div className="tc-blank">
          <p>还没有任务</p>
          <p>要几步配合才做得完的事，主助手会拆成任务列在这里</p>
          {!composing && (
            <button type="button" className="btn" onClick={() => setComposing(true)}>
              写下要做的事
            </button>
          )}
        </div>
      ) : (
        <>
          <WaitingSection
            plans={plans}
            cards={cards}
            decisions={openDecisions}
            userTasks={lists.user}
            kit={kit}
            nameOf={nameOf}
            decisionMember={decisionMember}
            onPlan={jumpPlan}
            onCard={jumpCard}
            onDecision={jumpDecision}
          />
          <StuckSection
            tasks={lists.stuck}
            oldTasks={oldFailed}
            kit={kit}
            nameOf={nameOf}
            onJump={jumpSession}
          />
          <RunningSection
            tasks={lists.running}
            oldTasks={oldRunning}
            live={live}
            members={workspace.availableMembers}
            pausedIds={new Set(Object.keys(workspace.memberPauses))}
            lookOf={lookOf}
            kit={kit}
            why={why}
            onJump={jumpSession}
          />
          <QueueSection
            tasks={lists.queued}
            oldTasks={oldQueued}
            kit={kit}
            context={{ paused: center.paused, nameOf }}
            onJump={jumpSession}
          />
          <ReviewSection tasks={lists.review} kit={kit} nameOf={nameOf} />
          <FinishedSection
            center={center}
            decided={decided}
            kit={kit}
            nameOf={nameOf}
            onOpenCard={jumpCard}
          />
          <ReportPanel reports={center.reports} />
        </>
      )}

      {undo !== null && (
        <UndoToast undo={undo} onUndo={() => undoCancel(undo)} onDone={() => setUndo(null)} />
      )}

      <Dialog.Root
        open={dialogDecision !== ''}
        onOpenChange={(value) => {
          if (!value) setDialogDecision('');
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog decision-dialog" aria-describedby={undefined}>
            <Dialog.Title className="dialog-title">任务决策</Dialog.Title>
            {dialogDecision !== '' && <DecisionCard decisionId={dialogDecision} />}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

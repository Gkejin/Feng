import { useEffect, useRef, useState } from 'react';
import {
  APPROVALS,
  Dialog,
  decidedCards,
  EMPTY_APPROVALS_STORE,
  EMPTY_WORKSPACE_STORE,
  onDispatchState,
  pendingCards,
  pendingPlans,
  useHost,
  useMemberLook,
  useFocusTarget,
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
import { RunningSection } from './CenterRunning';
import { FinishedSection } from './CenterFinished';
import { CenterSwitches } from './CenterSwitches';
import { lookupTasks, reopenTask, stopTask, withNextStep } from './center-actions';
import { blockedText } from './capacity';
import { cardTarget, toggleOpen } from './approval-target';
import { APPROVAL_GONE, CENTER_APPROVAL_FOCUS, openApprovalPlan } from './open-approval';
import { CENTER_TASK_FOCUS, TASK_GONE } from './open-task';
import {
  doerName,
  isFinishedTask,
  movedLabel,
  needsUser,
  sectionOf,
  stallText,
  stopStateOf,
  STOPPED_TEXT,
  summaryText,
  type DispatchStall,
  type SectionKey,
  type StopMark,
} from './center-view';
import { useTaskBoard, type CenterTaskItem, type DecisionItem, type TaskItem } from './session';
import { UndoToast, type Undo } from './UndoToast';

/** 左栏底「任务中心」入口上的件数：等你处理那组有多少件。 */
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

/** 「做了多久」「多久前」每分钟走一次；来了新数据当场对一次表，刚打开页时不拿开页那一刻去算。 */
function useMinuteNow(data: unknown): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    setNow(Date.now());
  }, [data]);
  return now;
}

/** 等多久还没收到第一份状态就算没读出来。 */
const LOAD_WAIT_MS = 15_000;
/** 「已发」那句停多久。 */
const SENT_NOTE_MS = 10_000;

/**
 * 任务中心整页：工具条（概况、新任务、两个开关）下面，等你处理整宽置顶；
 * 再往下左列卡住、进行中（按成员成卡）、排队中，右列待验收、已结束、报告，窄了合成一列。
 * 展开着的那件换了组时原地标一句、收起后再挪，按钮不会在鼠标底下换成别的件。
 * 规格见记忆仓库 项目/风/调研/界面参考/任务中心页/任务中心页.md「规格草稿」。
 */
export function TaskBoard() {
  const host = useHost();
  const board = useTaskBoard();
  const { center } = board;
  const approvals = useStore(useService(APPROVALS)?.store ?? EMPTY_APPROVALS_STORE);
  const workspaceService = useService(WORKSPACE);
  const workspace = useStore(workspaceService?.store ?? EMPTY_WORKSPACE_STORE);
  const lookOf = useMemberLook(workspaceService);
  const now = useMinuteNow(center.tasks);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState<{ id: string; section: SectionKey; index: number } | null>(null);
  const [dialogDecision, setDialogDecision] = useState('');
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState({ title: '', goal: '' });
  const [sent, setSent] = useState('');
  const sentTimer = useRef<number | undefined>(undefined);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [stops, setStops] = useState<ReadonlyMap<string, StopMark>>(() => new Map());
  const [note, setNote] = useState('');
  const [slow, setSlow] = useState(false);
  const [retry, setRetry] = useState(0);
  const [stall, setStall] = useState<DispatchStall | null>(null);

  // 打开时、切回窗口时主动要一次最新状态。
  useEffect(() => {
    const refresh = (): void => {
      host.backend.command({ op: 'state' }).catch(() => undefined);
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [host]);

  // 派活停摆跟着派活状态走；推送只在进出停摆时发，打开时要一次当前的。
  useEffect(() => {
    let active = true;
    const off = onDispatchState((view) => {
      if (active) setStall(view.stall ?? null);
    });
    host.dispatch.command('state', {}).catch(() => undefined);
    return () => {
      active = false;
      off();
    };
  }, [host]);

  // 15 秒还没收到第一份状态：说没读出来，给「重新读取」。
  useEffect(() => {
    if (board.loaded) return undefined;
    const timer = window.setTimeout(() => setSlow(true), LOAD_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [board.loaded, retry]);

  useEffect(() => () => window.clearTimeout(sentTimer.current), []);

  // 点过「停下」的件换了人领、做完、取消或等太久，记号丢掉，以后别的原因回到排队时不再标成停下。
  useEffect(() => {
    setStops((current) => {
      const kept = [...current].filter(
        ([id, mark]) =>
          stopStateOf(
            center.tasks.find((task) => task.id === id),
            mark,
            now,
          ) !== '',
      );
      return kept.length === current.size ? current : new Map(kept);
    });
  }, [center.tasks, now]);

  const labelOf = (memberId: string): string => lookOf(memberId).label;
  const nameOf = (memberId: string): string => doerName(memberId, labelOf);
  const sessionIds = new Set(
    workspace.sessions.filter((session) => session.deletedAt === undefined).map((s) => s.id),
  );
  const sessionOf = (task: CenterTaskItem): string => {
    const id = task.claimSessionId || task.lastSessionId;
    return id !== '' && sessionIds.has(id) ? id : '';
  };
  const stopOf = (task: CenterTaskItem): ReturnType<typeof stopStateOf> =>
    stopStateOf(task, stops.get(task.id), now);
  const stoppedIds = new Set(
    center.tasks.filter((task) => stopOf(task) === 'stopped').map((task) => task.id),
  );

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
      tags.set(pinned.id, movedLabel(pinned, actual, stoppedIds.has(pinned.id)));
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

  const plans = pendingPlans(approvals);
  const cards = pendingCards(approvals);
  // 没有对话号的审批卡就地展开签条：记的是哪一张，批完那张从待批里消失，展开也就没了。
  const [openCard, setOpenCard] = useState('');
  const decided = decidedCards(approvals);
  // 只算任务中心的件和旧派活记录：和成员聊天不是任务，不进这里。
  const runningCount = lists.running.length + oldRunning.length;
  const queuedCount = lists.queued.length + oldQueued.length;
  const blocked = blockedText(board.capacity, nameOf, now);
  const stalled = stallText(stall, now);
  const why =
    runningCount > 0 || queuedCount === 0
      ? ''
      : workspace.allPaused
        ? '没开动：全部暂停开着'
        : lists.queued.some((task) => task.interrupted)
          ? '没开动：有活中途中断了，点开选「接着做」或「丢掉」'
          : lists.queued.length > 0 && lists.queued.every((task) => task.needsSplit)
            ? '没开动：排队的都在等主会话补步骤'
            : lists.queued.length > 0 && lists.queued.every((task) => task.held)
              ? '没开动：排队的都停下了，点开一件选「派出」'
              : lists.queued.length > 0 &&
                  lists.queued.every((task) => task.held || !task.dispatchRequested)
                ? '没开动：排队的等主会话或你派，点开一件选「派出」'
                : stalled !== ''
                  ? `没开动：${stalled}`
                  : blocked !== ''
                    ? `没开动：${blocked}`
                    : '没开动：还没派给成员';
  const waitingCount = plans.length + cards.length + openDecisions.length + lists.user.length;
  const summary = summaryText({
    waiting: waitingCount,
    running: runningCount,
    queued: queuedCount,
    review: lists.review.length,
  });
  const isEmpty =
    board.loaded &&
    center.tasks.length === 0 &&
    board.tasks.length === 0 &&
    plans.length + cards.length + openDecisions.length + decided.length === 0 &&
    center.finishedTotal <= 0;

  function jumpSession(sessionId: string): void {
    if (sessionId !== '') host.navigation.request('session', { sessionId });
    host.layout.show('center');
  }
  function jumpCard(card: ApprovalCard): void {
    if (cardTarget(card) === 'expand') {
      setOpenCard((current) => toggleOpen(current, card.approvalId));
      return;
    }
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

  // 别的插件经「task-board.open-approval」叫过来的审批卡：没有对话号的在「等你处理」里就地展开并滚到它，
  // 有对话号的照旧跳过去，待批里找不到的在「等你处理」上方写一句。
  const [focusCard, focusCardDone] = useFocusTarget(CENTER_APPROVAL_FOCUS);
  const [cardGone, setCardGone] = useState(false);
  useEffect(() => {
    if (focusCard === '') return;
    focusCardDone();
    const plan = openApprovalPlan(cards, focusCard);
    setCardGone(plan.kind === 'gone');
    if (plan.kind === 'jump') {
      host.navigation.request('session', { sessionId: plan.card.conversationId });
      host.focus.request(`approval:${plan.card.approvalId}`);
      host.layout.show('center');
      return;
    }
    if (plan.kind === 'gone') return;
    setOpenCard(focusCard);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        boardRef.current
          ?.querySelector(`[data-approval-row="${CSS.escape(focusCard)}"]`)
          ?.scrollIntoView({ block: 'nearest' });
      });
    });
  }, [focusCard, focusCardDone, cards, host]);

  // 群聊状态条、「task-board.open-task」叫过来的「task:编号」：展开那一件并滚到它（整页已由叫的一方打开）。
  // 没结束的在各组里；已结束的不在广播里，按编号取回来放进「已结束」最上面，取不到写一句。
  const [focusTask, focusDone] = useFocusTarget(CENTER_TASK_FOCUS);
  const [located, setLocated] = useState<CenterTaskItem | null>(null);
  const locateSeq = useRef(0);
  useEffect(() => {
    if (focusTask === '' || !board.loaded) return;
    focusDone();
    setOpen({ id: focusTask, section: 'hidden', index: 0 });
    const scroll = (): void => {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          boardRef.current
            ?.querySelector(`[data-task-id="${CSS.escape(focusTask)}"]`)
            ?.scrollIntoView({ block: 'nearest' });
        });
      });
    };
    locateSeq.current += 1;
    if (center.tasks.some((task) => task.id === focusTask)) {
      // 上回定位插进「已结束」最上面的那件不再留着。
      setLocated(null);
      scroll();
      return;
    }
    // 叫过来以后又叫了别的，先回来的这份不再用。
    const seq = locateSeq.current;
    void lookupTasks(host, [focusTask]).then((result) => {
      if (seq !== locateSeq.current) return;
      const task = result.ok ? result.tasks.find((item) => item.id === focusTask) : undefined;
      if (task === undefined) {
        setNote(
          result.ok
            ? TASK_GONE
            : withNextStep('没能找到这件任务', result.reason, '可以到「已结束」里按标题找'),
        );
        return;
      }
      setLocated(task);
      scroll();
    });
  }, [focusTask, focusDone, board.loaded, center.tasks, host]);

  function onCreated(id: string, title: string): void {
    setComposing(false);
    setSent(`已记下《${title}》，主会话补全步骤后由它派，或你点开选「派出」`);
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
      if (!result.ok) setNote(`没能撤销：${result.reason}。去已结束里点「重新打开」`);
    });
  }
  /** 停下在跑的：先记着「正在停」，命令没发出去就撤掉记号、说原因。 */
  function stop(task: CenterTaskItem): void {
    const mark: StopMark = {
      sessionId: task.claimSessionId,
      claimedAt: task.claimedAt,
      at: Date.now(),
    };
    setStops((current) => new Map(current).set(task.id, mark));
    setNote('');
    void stopTask(host, task.id, task.claimSessionId).then((result) => {
      if (result.ok) return;
      setStops((current) => {
        const next = new Map(current);
        next.delete(task.id);
        return next;
      });
      setNote(withNextStep('没能停下', result.reason, '再点一次「停下」试试'));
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
        rowText={stoppedIds.has(task.id) ? STOPPED_TEXT : rowText}
        now={now}
        events={center.events}
        nameOf={nameOf}
        sessionOf={sessionOf}
        stopping={stopOf(task) === 'stopping'}
        onStop={stop}
        onOpenSession={jumpSession}
        onCancelled={(cancelled) => setUndo({ taskId: cancelled.id, title: cancelled.title })}
      />
    ),
  };

  return (
    // 整页外框（宿主的 PluginPage）已经是名为「任务中心」的区域，这里不再套一层同名区域。
    <div className="tc tc-page" ref={boardRef}>
      <div className="page-content tc-page-inner">
        <div className="tc-bar">
          <p className="tc-summary" role="status">
            {board.loaded ? summary : ''}
          </p>
          {/* 一屏一个主动作：还没有任务时只留空状态里「写下要做的事」，有了任务页头才出「新任务」。 */}
          {isEmpty ? null : (
            <button
              type="button"
              className="btn btn-primary tc-new"
              aria-expanded={composing}
              onClick={() => setComposing(!composing)}
            >
              新任务
            </button>
          )}
        </div>
        <CenterSwitches allPaused={workspace.allPaused} onFail={setNote} />
        {center.schedulerAway && (
          <p className="tc-note">
            负责派活和验收的主会话现在没开：已经在做的照常做完，交回的等它再开时验收
          </p>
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
              <p>没能读到任务中心：等了 {String(LOAD_WAIT_MS / 1000)} 秒还没回话</p>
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
            <p className="tc-blank-title">还没有任务</p>
            <p>要几步配合才做得完的事，主会话会拆成任务列在这里</p>
            {!composing && (
              <button type="button" className="btn btn-primary" onClick={() => setComposing(true)}>
                写下要做的事
              </button>
            )}
          </div>
        ) : (
          <>
            <div className={waitingCount > 0 ? 'tc-pin is-hot' : 'tc-pin'}>
              {cardGone ? (
                <p className="tc-empty" role="status" data-testid="approval-gone">
                  {APPROVAL_GONE}
                </p>
              ) : null}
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
                openCard={openCard}
              />
            </div>
            <div className="tc-cols">
              <div className="tc-col">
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
                  members={workspace.availableMembers}
                  capacity={board.capacity}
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
                  context={{ nameOf, stopped: stoppedIds }}
                  onJump={jumpSession}
                />
              </div>
              <div className="tc-col is-side">
                <ReviewSection tasks={lists.review} kit={kit} nameOf={nameOf} />
                <FinishedSection
                  center={center}
                  decided={decided}
                  kit={kit}
                  nameOf={nameOf}
                  onOpenCard={jumpCard}
                  located={located}
                />
                <ReportPanel reports={center.reports} labelOf={labelOf} />
              </div>
            </div>
          </>
        )}

        {undo !== null && (
          <UndoToast undo={undo} onUndo={() => undoCancel(undo)} onDone={() => setUndo(null)} />
        )}
      </div>

      <Dialog.Root
        open={dialogDecision !== ''}
        onOpenChange={(value) => {
          if (!value) setDialogDecision('');
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog decision-dialog" aria-describedby={undefined}>
            <Dialog.Title className="dialog-title">等你定</Dialog.Title>
            {dialogDecision !== '' && <DecisionCard decisionId={dialogDecision} />}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

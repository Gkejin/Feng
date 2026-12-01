import { useEffect, useRef, useState } from 'react';
import {
  APPROVALS,
  clock,
  Dialog,
  decidedCards,
  elapsed,
  EMPTY_APPROVALS_STORE,
  EMPTY_WORKSPACE_STORE,
  pendingCards,
  pendingPlans,
  useFocusTarget,
  useHost,
  useMemberLook,
  useNow,
  useService,
  memberDisplayName,
  useStore,
  WORKSPACE,
  type ApprovalCard,
  type Badge,
  type PlanCardData,
} from '@host';
import { DecisionCard } from './DecisionCard';
import { TaskCenter } from './TaskCenter';
import { useTaskBoard, type DecisionItem, type TaskItem } from './session';

/** 抽屉条上的件数：等你处理那组有多少件。 */
export function useWaitingBadge(): Badge {
  const board = useTaskBoard();
  const approvals = useStore(useService(APPROVALS)?.store ?? EMPTY_APPROVALS_STORE);
  const waiting =
    pendingCards(approvals).length +
    pendingPlans(approvals).length +
    board.decisions.filter((item) => item.status === 'open').length +
    board.tasks.filter(
      (task) =>
        task.status === 'failed' || (task.status === 'queued' && task.sessionIds.length === 0),
    ).length;
  return { count: waiting, label: `等你处理，${waiting} 件` };
}

const DECIDED: Readonly<Record<string, string>> = {
  approved: '批了',
  rejected: '没批',
  auto: '自动放行',
  withdrawn: '撤回了',
  expired: '已失效',
};

/** 右栏总任务清单：等你处理、执行中、排队、已完成四组。 */
export function TaskBoard() {
  const host = useHost();
  const board = useTaskBoard();
  const approvals = useStore(useService(APPROVALS)?.store ?? EMPTY_APPROVALS_STORE);
  const workspace = useStore(useService(WORKSPACE)?.store ?? EMPTY_WORKSPACE_STORE);
  const lookOf = useMemberLook(useService(WORKSPACE));
  const [expanded, setExpanded] = useState(false);
  const [dialogDecision, setDialogDecision] = useState('');
  const boardRef = useRef<HTMLDivElement | null>(null);
  const [focusTarget, focusDone] = useFocusTarget('task-board:');
  // 命令面板的「任务清单」把焦点落到整块板上：宽档右栏本来就在，这一步就是它的可见反应。
  useEffect(() => {
    if (focusTarget !== 'top') return;
    boardRef.current?.focus();
    focusDone();
  }, [focusTarget, focusDone]);

  const pending = pendingCards(approvals);
  const plans = pendingPlans(approvals);
  const decided = decidedCards(approvals);
  const openDecisions = board.decisions.filter((item) => item.status === 'open');
  const failed = board.tasks.filter((task) => task.status === 'failed');
  const orphan = board.tasks.filter(
    (task) => task.status === 'queued' && task.sessionIds.length === 0,
  );
  const runningTasks = board.tasks.filter((task) => task.status === 'running');
  const decisionTasks = new Set(openDecisions.map((item) => item.taskId));
  const queued = board.tasks.filter(
    (task) => task.status === 'queued' && task.sessionIds.length > 0 && !decisionTasks.has(task.id),
  );
  const completedTasks = board.tasks.filter((task) => task.status === 'completed');
  const live = workspace.sessions.flatMap((session) =>
    (workspace.running[session.id] ?? []).map((memberId) => ({ session, memberId })),
  );
  const now = useNow(runningTasks.length > 0 || live.length > 0);
  const waiting =
    pending.length + plans.length + openDecisions.length + failed.length + orphan.length;
  const working = runningTasks.length + live.length;
  const total = waiting + working + queued.length;
  const strayBlocked = board.tasks.some(
    (task) => task.status === 'blocked' && !decisionTasks.has(task.id),
  );
  // 任务中心里有任务时不说「还没有任务」：派活记录空着，任务中心那一组照样摆出来。
  const isEmpty =
    total + completedTasks.length + decided.length === 0 &&
    !strayBlocked &&
    board.center.tasks.length === 0;

  const groupName = (groupId: string): string =>
    workspace.groups.find((group) => group.id === groupId)?.name ?? '';
  const memberName = (memberId: string): string =>
    memberDisplayName(lookOf(memberId).label, memberId);
  const memberOf = (task: TaskItem): string =>
    task.memberId !== '' ? task.memberId : (task.memberIds[0] ?? '');
  const taskOf = (taskId: string): TaskItem | null =>
    board.tasks.find((task) => task.id === taskId) ?? null;

  function jumpSession(sessionId: string): void {
    if (sessionId !== '') {
      host.navigation.request('session', { sessionId });
    }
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

  function jumpDecision(decision: DecisionItem): void {
    const task = taskOf(decision.taskId);
    if (task !== null && task.sessionIds.length > 0) {
      jumpSession(task.sessionIds[0] ?? '');
      return;
    }
    setDialogDecision(decision.id);
  }

  function goToGroup(): void {
    document.querySelector<HTMLTextAreaElement>('[aria-label="消息输入框"]')?.focus();
  }

  return (
    <div className="board" ref={boardRef} tabIndex={-1}>
      <h2 className="board-title">
        任务清单<span>{total} 件在办</span>
      </h2>

      {!isEmpty && (
        <>
          <section className="board-group" aria-label="等你处理">
            <h3 className={waiting > 0 ? 'board-head is-hot' : 'board-head'}>
              <span>等你处理</span>
              <span>{waiting}</span>
            </h3>
            {waiting === 0 ? (
              <div className="board-empty">
                <p>没有要你处理的事</p>
                <p>只读动作已按你的设置自动放行</p>
              </div>
            ) : (
              <ul className="board-list">
                {plans.map((plan) => (
                  <li key={plan.id}>
                    <button type="button" className="board-item" onClick={() => jumpPlan(plan)}>
                      <span className="board-item-title">计划：{plan.goal}</span>
                      <span className="board-item-meta">
                        <b>{memberName(plan.memberId)}</b> · {clock(plan.at)} 提出 · 计划
                      </span>
                    </button>
                  </li>
                ))}
                {pending.map((card) => (
                  <li key={card.approvalId}>
                    <button type="button" className="board-item" onClick={() => jumpCard(card)}>
                      <span className="board-item-title">{card.title}</span>
                      <span className="board-item-meta">
                        <b>{memberName(card.memberId)}</b> · {clock(card.createdAt)} 提出
                        {card.category === 'delete' ? ' · 删除' : ''}
                        {card.category === 'question' ? ' · 问你' : ''}
                      </span>
                    </button>
                  </li>
                ))}
                {openDecisions.map((decision) => (
                  <li key={decision.id}>
                    <button
                      type="button"
                      className="board-item"
                      onClick={() => jumpDecision(decision)}
                    >
                      <span className="board-item-title">决策：{decision.question}</span>
                      <span className="board-item-meta">
                        <b>{memberName(taskOf(decision.taskId)?.memberId ?? '')}</b> ·{' '}
                        {clock(decision.createdAt)} 提出 · 等你定
                      </span>
                    </button>
                  </li>
                ))}
                {orphan.map((task) => (
                  <li key={task.id}>
                    <button
                      type="button"
                      className="board-item"
                      onClick={() => jumpSession(task.sessionIds[0] ?? '')}
                    >
                      <span className="board-item-title">{task.title}</span>
                      <span className="board-item-meta">
                        <span className="is-danger">
                          没派出去：{task.failureReason || '没有可用成员'}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
                {failed.map((task) => (
                  <li key={task.id}>
                    <button
                      type="button"
                      className="board-item"
                      onClick={() => jumpSession(task.sessionIds[0] ?? '')}
                    >
                      <span className="board-item-title">{task.title}</span>
                      <span className="board-item-meta">
                        <b>{memberName(memberOf(task))}</b> ·{' '}
                        <span className="is-danger">没成：{task.failureReason || '没有说明'}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="board-group" aria-label="执行中">
            <h3 className="board-head">
              <span>执行中</span>
              <span>{working}</span>
            </h3>
            {working === 0 ? (
              <div className="board-empty">
                <p>没有成员在干活</p>
              </div>
            ) : (
              <ul className="board-list">
                {runningTasks.map((task) => (
                  <li key={task.id}>
                    <button
                      type="button"
                      className="board-item"
                      onClick={() => jumpSession(task.sessionIds[0] ?? '')}
                    >
                      <span className="board-item-title">{task.title}</span>
                      <span className="board-item-meta">
                        <b>{memberName(memberOf(task))}</b> ·{' '}
                        {task.totalSteps > 0
                          ? `第 ${task.stepIndex >= 0 ? task.stepIndex + 1 : task.currentStep || 1} 步，共 ${task.totalSteps} 步`
                          : `在做 · ${elapsed(now - (task.startedAt || now))}`}
                      </span>
                    </button>
                  </li>
                ))}
                {live.map(({ session, memberId }) => (
                  <li key={`${session.id}~${memberId}`}>
                    <button
                      type="button"
                      className="board-item"
                      onClick={() => jumpSession(session.id)}
                    >
                      <span className="board-item-title">
                        {session.title || groupName(session.groupId)}
                      </span>
                      <span className="board-item-meta">
                        <b>{memberName(memberId)}</b> · 在回话 · {groupName(session.groupId)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="board-group" aria-label="排队">
            <h3 className="board-head">
              <span>排队</span>
              <span>{queued.length}</span>
            </h3>
            {queued.length === 0 ? (
              <div className="board-empty">
                <p>没有排队的</p>
              </div>
            ) : (
              <ul className="board-list">
                {queued.map((task, index) => (
                  <li key={task.id}>
                    <button
                      type="button"
                      className="board-item"
                      onClick={() => jumpSession(task.sessionIds[0] ?? '')}
                    >
                      <span className="board-item-title">{task.title}</span>
                      <span className="board-item-meta">
                        <b>{memberName(memberOf(task))}</b> ·{' '}
                        {index === 0 ? '等空位' : `前面还有 ${index} 件`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {completedTasks.length + decided.length > 0 && (
            <section className="board-group" aria-label="已完成">
              <h3 className="board-head">
                <span>已完成</span>
                <span>{completedTasks.length + decided.length}</span>
              </h3>
              <ul className="board-list">
                {completedTasks
                  .slice()
                  .reverse()
                  .slice(0, expanded ? 50 : 3)
                  .map((task) => (
                    <li key={task.id}>
                      <button
                        type="button"
                        className="board-item"
                        onClick={() => jumpSession(task.sessionIds[0] ?? '')}
                      >
                        <span className="board-item-title">{task.title}</span>
                        <span className="board-item-meta">
                          <b>{memberName(memberOf(task))}</b> ·{' '}
                          {task.durationMs > 0
                            ? elapsed(task.durationMs)
                            : clock(task.finishedAt || task.createdAt)}
                        </span>
                      </button>
                    </li>
                  ))}
                {decided
                  .slice(0, expanded ? 50 : Math.max(0, 3 - completedTasks.length))
                  .map((card) => (
                    <li key={card.approvalId} className="board-item is-static">
                      <span className="board-item-title">
                        {DECIDED[card.status] ?? card.status}：{card.title}
                      </span>
                      <span className="board-item-meta">
                        <b>{memberName(card.memberId)}</b> · {clock(card.updatedAt)}
                        {card.reason !== '' ? ` · ${card.reason}` : ''}
                      </span>
                    </li>
                  ))}
              </ul>
              {!expanded && completedTasks.length + decided.length > 3 && (
                <button type="button" className="link-btn" onClick={() => setExpanded(true)}>
                  还有 {Math.min(50, completedTasks.length + decided.length) - 3} 件
                </button>
              )}
            </section>
          )}
        </>
      )}

      <TaskCenter />

      {isEmpty && (
        <div className="board-empty is-all">
          <p>还没有任务</p>
          <p>要几步配合才做得完的事，主会话会拆成任务列在这里</p>
          {/* 还没有群就没有输入框可去：这时中栏只给「建一个群」一个动作 */}
          {workspace.groups.length > 0 && (
            <button type="button" className="btn" onClick={goToGroup}>
              写下要做的事
            </button>
          )}
        </div>
      )}

      <Dialog.Root
        open={dialogDecision !== ''}
        onOpenChange={(open) => {
          if (!open) setDialogDecision('');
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

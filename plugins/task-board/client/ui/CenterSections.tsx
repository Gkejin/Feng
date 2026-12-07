import { useState } from 'react';
import { dayLabel, Slot, type ApprovalCard, type PlanCardData } from '@host';
import { cardTarget } from './approval-target';
import type { CenterData, CenterTaskItem, DecisionItem, TaskItem } from './session';
import { PlainRow, Preview, SectionHead, TaskRow, type RowKit } from './CenterRows';
import {
  changedCountText,
  doerOf,
  queueReason,
  spanText,
  stuckMeta,
  type QueueContext,
} from './center-view';

/** 等你处理：审批、计划、决策、要本人出面的件；只收真要本人出面的。 */
export function WaitingSection({
  plans,
  cards,
  decisions,
  userTasks,
  kit,
  nameOf,
  decisionMember,
  onPlan,
  onCard,
  onDecision,
  openCard = '',
}: {
  readonly plans: readonly PlanCardData[];
  readonly cards: readonly ApprovalCard[];
  readonly decisions: readonly DecisionItem[];
  readonly userTasks: readonly CenterTaskItem[];
  readonly kit: RowKit;
  readonly nameOf: (memberId: string) => string;
  readonly decisionMember: (decision: DecisionItem) => string;
  readonly onPlan: (plan: PlanCardData) => void;
  readonly onCard: (card: ApprovalCard) => void;
  readonly onDecision: (decision: DecisionItem) => void;
  /** 就地展开着签条的那张卡（没有对话号的卡点了在行下展开）；没有是空串。 */
  readonly openCard?: string;
}) {
  const total = plans.length + cards.length + decisions.length + userTasks.length;
  const when = (at: number): string => dayLabel(at, kit.now);
  return (
    <section className="tc-section" aria-label="等你处理">
      <SectionHead title="等你处理" count={total} tone={total > 0 ? 'hot' : ''} />
      {total === 0 ? (
        <p className="tc-empty">没有要你处理的事</p>
      ) : (
        <ul className="tc-list">
          {plans.map((plan) => (
            <PlainRow
              key={plan.id}
              title={`计划：${plan.goal}`}
              meta={`${nameOf(plan.memberId)} ${when(plan.at)} 提出`}
              go
              onClick={() => onPlan(plan)}
            />
          ))}
          {cards.map((card) => {
            const meta = `${nameOf(card.memberId)} ${when(card.createdAt)} 提出${
              card.category === 'delete'
                ? ' · 会删改文件'
                : card.category === 'question'
                  ? ' · 问你'
                  : ''
            }`;
            if (cardTarget(card) === 'jump') {
              return (
                <PlainRow
                  key={card.approvalId}
                  title={card.title}
                  meta={meta}
                  go
                  onClick={() => onCard(card)}
                />
              );
            }
            // 没有对话号的卡（守卫、撤回发来的）：时间线里没有这一步，就在这一行下面展开签条，批、拒、改一步都在这里。
            const open = openCard === card.approvalId;
            return (
              <li key={card.approvalId} className="tc-item" data-approval-row={card.approvalId}>
                <button
                  type="button"
                  className="tc-row has-go"
                  aria-expanded={open}
                  onClick={() => onCard(card)}
                >
                  <span className="tc-row-title" title={card.title}>
                    {card.title}
                  </span>
                  {meta !== '' && <span className="tc-row-meta">{meta}</span>}
                  <span className="tc-go">{open ? '收起' : '去处理'}</span>
                </button>
                {open ? (
                  <Slot
                    name="timeline.approval"
                    props={{ approvalId: card.approvalId, title: card.title }}
                  />
                ) : null}
              </li>
            );
          })}
          {decisions.map((decision) => (
            <PlainRow
              key={decision.id}
              title={`等你定：${decision.question}`}
              meta={`${decisionMember(decision)} ${when(decision.createdAt)} 提出`}
              go
              onClick={() => onDecision(decision)}
            />
          ))}
          {userTasks.map((task, index) => (
            <TaskRow
              key={task.id}
              task={task}
              section="user"
              index={index}
              meta={{ text: `${when(task.createdAt)} 记下`, warn: false }}
              kit={kit}
              go
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** 旧派活记录里没进任务中心的失败件：没派出去、没做成。 */
function oldFailureText(task: TaskItem): string {
  const reason = task.failureReason === '' ? '没有说明' : task.failureReason;
  return task.sessionIds.length === 0 ? `没能派出去：${reason}` : `没能做完：${reason}`;
}

/** 卡住：主助手处理，不进等你处理；先露 5 件。 */
export function StuckSection({
  tasks,
  oldTasks,
  kit,
  nameOf,
  onJump,
}: {
  readonly tasks: readonly CenterTaskItem[];
  readonly oldTasks: readonly TaskItem[];
  readonly kit: RowKit;
  readonly nameOf: (memberId: string) => string;
  readonly onJump: (sessionId: string) => void;
}) {
  const total = tasks.length + oldTasks.length;
  if (total === 0) return null;
  const rows = [
    ...tasks.map((task, index) => (
      <TaskRow
        key={task.id}
        task={task}
        section="stuck"
        index={index}
        meta={{ text: stuckMeta(task, kit.now, nameOf(doerOf(task))), warn: false }}
        kit={kit}
      />
    )),
    ...oldTasks.map((task) => (
      <PlainRow
        key={`old-${task.id}`}
        title={task.title}
        meta={oldFailureText(task)}
        onClick={() => onJump(task.sessionIds[0] ?? '')}
      />
    )),
  ];
  return (
    <section className="tc-section" aria-label="卡住">
      <SectionHead title="卡住" count={total} tone="warn" note="主助手会处理" />
      <Preview rows={rows} keep={tasks.findIndex((task) => task.id === kit.openId)} />
    </section>
  );
}

/** 排队中：按派活顺序先露 5 件，每件写为什么还没开始。 */
export function QueueSection({
  tasks,
  oldTasks,
  kit,
  context,
  onJump,
}: {
  readonly tasks: readonly CenterTaskItem[];
  readonly oldTasks: readonly TaskItem[];
  readonly kit: RowKit;
  readonly context: QueueContext;
  readonly onJump: (sessionId: string) => void;
}) {
  const total = tasks.length + oldTasks.length;
  const rows = [
    ...tasks.map((task, index) => (
      <TaskRow
        key={task.id}
        task={task}
        section="queued"
        index={index}
        meta={{ text: queueReason(task, context), warn: false }}
        kit={kit}
      />
    )),
    ...oldTasks.map((task) => (
      <PlainRow
        key={`old-${task.id}`}
        title={task.title}
        meta="等空位"
        onClick={() => onJump(task.sessionIds[0] ?? '')}
      />
    )),
  ];
  return (
    <section className="tc-section" aria-label="排队中">
      <SectionHead title="排队中" count={total} />
      {total === 0 ? (
        <p className="tc-empty">没有排队的任务</p>
      ) : (
        <Preview rows={rows} keep={tasks.findIndex((task) => task.id === kit.openId)} />
      )}
    </section>
  );
}

/** 待验收：默认收起，主助手会验收。 */
export function ReviewSection({
  tasks,
  kit,
  nameOf,
}: {
  readonly tasks: readonly CenterTaskItem[];
  readonly kit: RowKit;
  readonly nameOf: (memberId: string) => string;
}) {
  const holdsOpen = tasks.some((task) => task.id === kit.openId);
  const [open, setOpen] = useState(false);
  if (tasks.length === 0) return null;
  const shown = open || holdsOpen;
  const metaOf = (task: CenterTaskItem): string => {
    if (task.status === 'accepted') return '验收通过，正在把改动合进去';
    const at = task.submittedAt > 0 ? `${dayLabel(task.submittedAt, kit.now)} ` : '';
    return `${nameOf(doerOf(task))} ${at}交回 · ${changedCountText(task)}`;
  };
  return (
    <section className="tc-section" aria-label="待验收">
      <h3 className="tc-head">
        <button
          type="button"
          className="tc-fold"
          aria-expanded={shown}
          onClick={() => setOpen(!shown)}
        >
          <span className="tc-head-name">待验收</span>
          <span className="tc-head-note">主助手会验收，不用你动手</span>
          <span className="tc-count">{tasks.length}</span>
        </button>
      </h3>
      {shown && (
        <ul className="tc-list">
          {tasks.map((task, index) => (
            <TaskRow
              key={task.id}
              task={task}
              section="review"
              index={index}
              meta={{ text: metaOf(task), warn: false }}
              kit={kit}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** 用量过万按万写（「用量 12.3 万」），不到一万照写。 */
function amountText(n: number): string {
  if (n < 10_000) return String(n);
  return `${(n / 10_000).toFixed(1).replace(/\.0$/u, '')} 万`;
}

const CURRENCY: Readonly<Record<string, string>> = { USD: '美元', CNY: '元', RMB: '元' };

/** 费用带单位：美元、元写中文，别的币种照后端给的写。 */
function costText(cost: number, currency: string): string {
  const unit = CURRENCY[currency.trim().toUpperCase()] ?? currency.trim();
  return `费用 ${cost.toFixed(2)} ${unit}`.trim();
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/** 工作统计与导出：收在最底；没统计到的用量和费用不写。 */
export function ReportPanel({ reports }: { readonly reports: CenterData['reports'] }) {
  return (
    <details className="tc-reports">
      <summary>工作统计与导出</summary>
      {reports.stats.byMember.map((row) => (
        <p key={row.name}>
          {[
            `${row.name}：${String(row.tasks)} 件，通过 ${String(row.accepted)} 件`,
            row.duration === '' ? '' : `做了 ${row.duration}`,
            row.tokenReported ? `用量 ${amountText(row.input)}` : '',
            row.costReported ? costText(row.cost, row.currency) : '',
          ]
            .filter((part) => part !== '')
            .join('，')}
        </p>
      ))}
      <div className="tc-report-actions">
        <button
          type="button"
          className="link-btn"
          onClick={() => download('风-全部任务汇总.md', reports.handoff)}
        >
          导出全部任务汇总
        </button>
        <button
          type="button"
          className="link-btn"
          onClick={() => download('风-完工改动清单.md', reports.changes)}
        >
          导出改动清单
        </button>
        <button
          type="button"
          className="link-btn"
          onClick={() => download(reports.diary.filename, reports.diary.text)}
        >
          导出今日工作记录
        </button>
      </div>
    </details>
  );
}

/** 旧派活记录里在做的一件：有步骤写第几步，没有写做了多久。 */
export function oldRunningText(task: TaskItem, now: number): string {
  if (task.totalSteps > 0) {
    const step = task.stepIndex >= 0 ? task.stepIndex + 1 : task.currentStep || 1;
    return `第 ${String(step)} 步，共 ${String(task.totalSteps)} 步`;
  }
  const span = task.startedAt > 0 ? spanText(now - task.startedAt) : '';
  return span === '' ? '刚开始' : `做了 ${span}`;
}

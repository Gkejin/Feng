import { useState } from 'react';
import { clock, dayLabel, useHost } from '@host';
import type { CenterEventItem, CenterTaskItem } from './session';
import { Delivery, HandoffExport } from './CenterDelivery';
import {
  cancelTask,
  decideWatch,
  releaseTask,
  reopenTask,
  requeueTask,
  type CenterActionResult,
  withNextStep,
} from './center-actions';
import { changedCountText, doerOf, plainGoal, type SectionKey } from './center-view';
import {
  DISCARD_CONFIRM_NO,
  DISCARD_CONFIRM_TEXT,
  DISCARD_CONFIRM_YES,
  needsDiscardConfirm,
  undoAfterCancel,
} from './discard';
import { watchAlertShown, type WatchDecision } from './watch-alert';
import { WatchAlertBar, type WatchPending } from './WatchAlertBar';

/** 点开一件只看最近几条动静，全部记录在存档里。 */
const RECENT_EVENTS = 5;

/** 动静按类型给个说法：报进展、会话结束、联系不上、没动静分开写。 */
function eventKindText(kind: string): string {
  if (kind === 'progress') return '报进展';
  if (kind === 'process_exited') return '对话结束了';
  if (kind === 'hung') return '联系不上';
  if (kind === 'no_progress') return '没动静';
  return '';
}

/**
 * 展开后第一句：这件现在怎样了，用人话说。行里那句（排队原因、卡在哪）由上层传进来；
 * 跟行里那句一样就不再写一遍（走查第 45 条：「等主会话或你派」标题下和正文里各出现一次）。
 */
function leadOf(
  task: CenterTaskItem,
  section: SectionKey,
  rowText: string,
  now: number,
  nameOf: (memberId: string) => string,
): string {
  if (section === 'user') return task.goal === '' ? '照下面的步骤做' : plainGoal(task.goal);
  if (section === 'running') {
    if (task.progressText !== '') return `${task.progressText}（${clock(task.progressAt)}）`;
    return task.claimDoing === '' ? '刚开始，还没报进展' : task.claimDoing;
  }
  if (section === 'review') {
    if (task.status === 'accepted') return '验收通过了，正在把改动合进去';
    const at = task.submittedAt > 0 ? `${dayLabel(task.submittedAt, now)} ` : '';
    return `${nameOf(doerOf(task))} ${at}交回，等主会话验收 · ${changedCountText(task)}`;
  }
  if (section === 'finished') {
    if (task.status === 'cancelled') {
      return task.cancelReason === '' ? '已取消' : `已取消：${task.cancelReason}`;
    }
    const at = task.finishedAt > 0 ? dayLabel(task.finishedAt, now) : '';
    return ['已完成', at, nameOf(doerOf(task)), changedCountText(task)]
      .filter((part) => part !== '')
      .join(' · ');
  }
  // 合不进去的原始报错多是 git 原文，收在「详细要求和改动」里；这里只说谁在管。
  if (section === 'stuck' && task.mergeStatus === 'blocked') return '改动没合进去，主会话在处理';
  return rowText;
}

type ActionKind = 'stop' | 'release' | 'cancel' | 'requeue' | 'reopen';

/**
 * 按状态最多两个动作；改动没合进去的、等本人的这里不给动作。
 * 任务中心不自动派：排队的没人点名派过（或停下了）先给「派出」，派过的在等空位，只留「取消」。
 */
function actionsOf(task: CenterTaskItem, section: SectionKey): readonly ActionKind[] {
  if (section === 'running') return ['stop'];
  if (section === 'queued') {
    return task.interrupted || task.held || !task.dispatchRequested
      ? ['release', 'cancel']
      : ['cancel'];
  }
  if (section === 'stuck' && task.mergeStatus !== 'blocked') return ['requeue', 'cancel'];
  if (section === 'finished' && task.status === 'cancelled') return ['reopen'];
  return [];
}

const WATCH_FAILED: Readonly<Record<WatchDecision, string>> = {
  continue: '没能让它继续',
  retry_request: '没能重问这一次',
  stop_command: '没能停掉这条命令',
  stop_session: '没能停下',
};

const ACTION_TEXT: Readonly<Record<ActionKind, string>> = {
  stop: '停下',
  release: '派出',
  cancel: '取消',
  requeue: '重新派出',
  reopen: '重新打开',
};

/** 中断了的件：派出叫「接着做」（原工作副本接着用），取消叫「丢掉」（副本一起删）。 */
const INTERRUPTED_TEXT: Readonly<Partial<Record<ActionKind, string>>> = {
  release: '接着做',
  cancel: '丢掉',
};

function actionText(task: CenterTaskItem, kind: ActionKind): string {
  return (task.interrupted ? INTERRUPTED_TEXT[kind] : undefined) ?? ACTION_TEXT[kind];
}

/**
 * 点开一件：先说现在怎样了，再给能做的事，再一句目标；步骤、文件、改动收在「详细要求和改动」里。
 * section 是这件现在真正的状态（展开时挪了组也按真状态给动作），rowText 是行里那句。
 * 「停下」点了就停、不弹确认，由上层发命令并记着「正在停」，收起再展开也还在。
 */
export function CenterDetail({
  task,
  section,
  rowText,
  now,
  events,
  nameOf,
  sessionOf,
  stopping,
  onStop,
  onOpenSession,
  onCancelled,
}: {
  readonly task: CenterTaskItem;
  readonly section: SectionKey;
  readonly rowText: string;
  readonly now: number;
  readonly events: readonly CenterEventItem[];
  readonly nameOf: (memberId: string) => string;
  /** 这件在风里的对话编号；没有对话回空串。 */
  readonly sessionOf: (task: CenterTaskItem) => string;
  /** 点过「停下」、还在等它回到排队。 */
  readonly stopping: boolean;
  readonly onStop: (task: CenterTaskItem) => void;
  readonly onOpenSession: (sessionId: string) => void;
  readonly onCancelled: (task: CenterTaskItem) => void;
}) {
  const host = useHost();
  const [busy, setBusy] = useState<ActionKind | ''>('');
  const [problem, setProblem] = useState('');
  // 中断了的件点了「丢掉」、还没确认：原地问一句再删副本。
  const [confirming, setConfirming] = useState(false);
  const [watchPending, setWatchPending] = useState<WatchPending>('');
  const [watchProblem, setWatchProblem] = useState('');
  const [watchDone, setWatchDone] = useState('');
  // 看门狗报了、本人还没说继续等：预警条露出来，「停下」挪进条里，一屏只有一个停。
  const alert = section === 'running' && watchAlertShown(task.watchAlert) ? task.watchAlert : null;
  const recent = events.filter((event) => event.taskId === task.id).slice(-RECENT_EVENTS);
  const sessionId = section === 'queued' || section === 'stuck' ? '' : sessionOf(task);
  const actions = actionsOf(task, section).filter((kind) => alert === null || kind !== 'stop');
  const showSummary =
    task.submissionSummary !== '' && (section === 'review' || section === 'finished');

  async function run(kind: ActionKind, confirmed = false): Promise<void> {
    if (kind === 'stop') {
      onStop(task);
      return;
    }
    if (!confirmed && needsDiscardConfirm(task, kind)) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    setBusy(kind);
    setProblem('');
    let result: CenterActionResult;
    if (kind === 'cancel') result = await cancelTask(host, task.id);
    else if (kind === 'requeue') result = await requeueTask(host, task.id);
    else if (kind === 'release') result = await releaseTask(host, task.id);
    else result = await reopenTask(host, task.id);
    setBusy('');
    if (!result.ok) {
      setProblem(
        withNextStep(
          `没能${actionText(task, kind)}`,
          result.reason,
          `再点一次「${actionText(task, kind)}」试试`,
        ),
      );
      return;
    }
    if (kind === 'cancel' && undoAfterCancel(task)) onCancelled(task);
  }

  async function decide(decision: WatchDecision): Promise<void> {
    setWatchPending(decision);
    setWatchProblem('');
    setWatchDone('');
    const result = await decideWatch(host, task.id, decision);
    setWatchPending('');
    if (!result.ok) {
      setWatchProblem(withNextStep(WATCH_FAILED[decision], result.reason, '再点一次试试'));
      return;
    }
    if (decision === 'stop_command') setWatchDone('已让它停掉这条命令');
    if (decision === 'retry_request') setWatchDone('已让它把卡住的那次请求重发一遍');
  }

  const lead = leadOf(task, section, rowText, now, nameOf);
  const goal = plainGoal(task.goal);
  return (
    <div className="tc-detail">
      {lead !== '' && lead !== rowText && <p className="tc-lead">{lead}</p>}
      {alert !== null && (
        <WatchAlertBar
          alert={alert}
          now={now}
          pending={watchPending}
          stopping={stopping}
          problem={watchProblem}
          done={watchDone}
          onDecide={(decision) => void decide(decision)}
          onStop={() => onStop(task)}
        />
      )}
      {showSummary && <p className="tc-summary">{task.submissionSummary}</p>}
      {(actions.length > 0 || sessionId !== '') && (
        <div className="tc-actions">
          {sessionId !== '' && (
            <button type="button" className="tc-action" onClick={() => onOpenSession(sessionId)}>
              去对话看
            </button>
          )}
          {actions.map((kind) => {
            const waiting = kind === 'stop' && stopping;
            return (
              <button
                key={kind}
                type="button"
                className="tc-action"
                aria-busy={busy === kind || waiting}
                disabled={busy !== '' || waiting}
                onClick={() => void run(kind)}
              >
                {waiting ? '正在停下…' : actionText(task, kind)}
              </button>
            );
          })}
        </div>
      )}
      {confirming && (
        <div className="tc-note is-warn" role="alert">
          <p>{DISCARD_CONFIRM_TEXT}</p>
          <div className="tc-actions">
            <button
              type="button"
              className="tc-action"
              disabled={busy !== ''}
              onClick={() => void run('cancel', true)}
            >
              {DISCARD_CONFIRM_YES}
            </button>
            <button type="button" className="tc-action" onClick={() => setConfirming(false)}>
              {DISCARD_CONFIRM_NO}
            </button>
          </div>
        </div>
      )}
      {problem !== '' && (
        <p className="tc-note is-warn" role="alert">
          {problem}
        </p>
      )}
      {section === 'user' && task.steps.length > 0 && (
        <ol className="tc-steps">
          {task.steps.map((step, index) => (
            <li key={index}>{step}</li>
          ))}
        </ol>
      )}
      {section !== 'user' && task.goal !== '' && (
        <p className="tc-goal">
          <span>目标</span>
          {goal}
        </p>
      )}
      <details className="tc-extra">
        <summary>详细要求和改动</summary>
        <dl className="tc-facts">
          {goal !== task.goal.trim() && (
            <>
              <dt>目标原文</dt>
              <dd>{task.goal}</dd>
            </>
          )}
          <dt>允许改的文件</dt>
          <dd>{task.readOnly ? '只看不改' : task.writeScope.join('、') || '没限定范围'}</dd>
          {task.mergeStatus === 'blocked' && task.mergeError !== '' && (
            <>
              <dt>没合进去的原因</dt>
              <dd>{task.mergeError}</dd>
            </>
          )}
          {section !== 'user' && task.steps.length > 0 && (
            <>
              <dt>步骤</dt>
              <dd>
                <ol>
                  {task.steps.map((step, index) => (
                    <li key={index}>{step}</li>
                  ))}
                </ol>
              </dd>
            </>
          )}
          {task.verify !== '' && (
            <>
              <dt>怎么验收</dt>
              <dd>{task.verify}</dd>
            </>
          )}
          {task.submissionCommit !== '' && (
            <>
              <dt>改动编号</dt>
              <dd>
                <code>{task.submissionCommit.slice(0, 7)}</code>
              </dd>
            </>
          )}
          {task.version > 1 && task.versionNote !== '' && (
            <>
              <dt>改过要求（第 {task.version} 版）</dt>
              <dd>{task.versionNote}</dd>
            </>
          )}
          {task.reviewVerdict === 'rejected' && task.reviewNote !== '' && (
            <>
              <dt>上次没过</dt>
              <dd>{task.reviewNote}</dd>
            </>
          )}
        </dl>
        <Delivery task={task} nameOf={nameOf} />
        {recent.length > 0 && (
          <ol className="tc-events" aria-label="最近的动静">
            {recent.map((event, index) => (
              <li key={`${String(event.at)}-${String(index)}`}>
                <time>{dayLabel(event.at, now)}</time>
                {eventKindText(event.kind) === '' ? ' ' : ` ${eventKindText(event.kind)}：`}
                {event.text}
              </li>
            ))}
          </ol>
        )}
        <HandoffExport taskId={task.id} />
      </details>
    </div>
  );
}

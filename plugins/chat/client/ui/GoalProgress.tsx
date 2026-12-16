/**
 * 输入框上方的模式进度（走查 97）：目标模式跑到第几轮、在跑还是停了；计划模式有计划等你批时说一句，
 * 能就地展开那张计划卡（审批插件的 timeline.plan 卡，按会话号对上）批准或接着改。
 * 普通模式、目标还没定（等第一句当目标）时这一行不出现。
 */
import { useState } from 'react';
import {
  APPROVALS,
  EMPTY_APPROVALS_STORE,
  Icon,
  planFor,
  Slot,
  useService,
  useStore,
  type MemberLook,
} from '@host';
import { goalProgress, type ComposerScope } from './composer-scope';

export function GoalProgress({
  sessionId,
  scope,
  lookOf,
}: {
  readonly sessionId: string;
  readonly scope: ComposerScope;
  readonly lookOf: (memberId: string) => MemberLook;
}) {
  const approvals = useService(APPROVALS);
  // 审批里这个会话等你批的那份计划是谁交的：没有（审批插件没装、还没收到）就只说一句，不给展开。
  const planMember = useStore(approvals?.store ?? EMPTY_APPROVALS_STORE, (data) =>
    sessionId === '' ? null : (planFor(data, sessionId)?.memberId ?? null),
  );
  const planReady = planMember !== null;
  const memberLabel = planMember === null ? '' : lookOf(planMember).label;
  const [showPlan, setShowPlan] = useState(false);
  const goal = goalProgress(scope.mode, scope.goal);
  const planWaiting = scope.mode === 'plan' && scope.planCardId !== '';

  if (goal === null && !planWaiting) return null;
  if (goal !== null) {
    return (
      <p
        className={goal.attention ? 'composer-status is-notice' : 'composer-status'}
        role="status"
        data-kind="goal-progress"
        data-status={goal.status}
        title={goal.objective === '' ? undefined : goal.objective}
      >
        <Icon name="gauge" small />
        {goal.text}
      </p>
    );
  }
  return (
    <div className="composer-plan" data-kind="plan-waiting">
      <p className="composer-status is-notice" role="status">
        <Icon name="list" small />
        计划等你批
        {planReady && (
          <>
            {' '}
            <button
              type="button"
              className="link-btn"
              aria-expanded={showPlan}
              onClick={() => setShowPlan((value) => !value)}
            >
              {showPlan ? '收起计划' : '看计划'}
            </button>
          </>
        )}
      </p>
      {planReady && showPlan && (
        <Slot
          name="timeline.plan"
          props={{ taskId: sessionId, memberLabel, steps: [], live: true }}
        />
      )}
    </div>
  );
}

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { latestPlanFor, messageOf, planFor } from '@host';
import { executePlan, revisePlan, useQueue } from './session';

const STEPS_SHOWN = 5;

/**
 * S22 计划卡：点「按此执行」之前写操作一直被后端拦着。焦点和回车默认给「接着改」，
 * 不让一路回车就把计划放行。风重启时还没点头的计划留一张「已失效」，不能再批。
 */
export function PlanCard({
  taskId,
  memberLabel,
  live = true,
}: {
  taskId: string;
  memberLabel: string;
  live?: boolean;
}) {
  const data = useQueue();
  const plan = planFor(data, taskId);
  const latest = latestPlanFor(data, taskId);
  // 这件任务最近那份批了或退回了：从时间线收走；重启后失效的留一张说明。
  const expired = plan === null && latest?.expired === true;
  const settled = plan === null && latest !== null && !expired;
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lastAction, setLastAction] = useState<'' | 'execute' | 'revise'>('');
  const [allSteps, setAllSteps] = useState(false);
  const reviseRef = useRef<HTMLButtonElement>(null);
  const shownId = useRef('');

  useEffect(() => {
    if (shownId.current === taskId) return;
    shownId.current = taskId;
    setReason('');
    setBusy(false);
    setError('');
    setLastAction('');
    setAllSteps(false);
  }, [taskId]);

  useEffect(() => {
    reviseRef.current?.focus();
  }, [plan?.id]);

  if (settled) {
    return null;
  }

  if (expired) {
    return (
      <section className="slip plan-card is-settled" aria-label="计划已失效">
        <header className="slip-head">
          <span>已失效 · 风重启过，这个计划没执行</span>
        </header>
        <div className="slip-body">
          <p className="slip-why">{memberLabel}提出的计划</p>
        </div>
      </section>
    );
  }

  // 这一轮已经结束、计划又不在手上（比如审批插件关着）：不再说「还在路上」。
  if (plan === null && !live) {
    return null;
  }

  if (plan === null) {
    return (
      <section className="slip plan-card" aria-label="计划等你点头">
        <header className="slip-head">
          <span>计划等你点头</span>
        </header>
        <div className="slip-body">
          <p className="slip-why">{memberLabel}提出了一个计划</p>
          <p className="slip-note">计划还在路上，一两秒就到。</p>
        </div>
      </section>
    );
  }

  const shownSteps = allSteps ? plan.steps : plan.steps.slice(0, STEPS_SHOWN);

  async function submit(action: 'execute' | 'revise'): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError('');
    setLastAction(action);
    try {
      if (action === 'execute') {
        await executePlan(plan!);
      } else {
        await revisePlan(plan!, reason);
      }
    } catch (failure: unknown) {
      setError(
        `${action === 'execute' ? '没能按此执行' : '修改意见没发出去'}：${messageOf(failure)}`,
      );
    } finally {
      setBusy(false);
    }
  }

  function onReasonKey(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit('revise');
    }
  }

  function onPlanKey(event: KeyboardEvent<HTMLElement>): void {
    if (
      event.key === 'Enter' &&
      !event.nativeEvent.isComposing &&
      event.target instanceof HTMLButtonElement &&
      event.target.dataset['planPrimary'] === 'true'
    ) {
      event.preventDefault();
      void submit('revise');
    }
  }

  return (
    <section
      className="slip plan-card"
      id={`plan-${plan.taskId}`}
      data-plan-id={plan.id}
      aria-label={`计划等你点头：${plan.goal}`}
      aria-busy={busy}
      onKeyDown={onPlanKey}
    >
      <header className="slip-head">
        <span>计划等你点头</span>
      </header>
      <div className="slip-body">
        <p className="slip-why">{plan.goal}</p>
        <ol className="plan-steps">
          {shownSteps.map((step, index) => (
            <li key={`${index}-${step}`}>
              {index + 1}. {step}
            </li>
          ))}
        </ol>
        {plan.steps.length > STEPS_SHOWN && (
          <button type="button" className="link-btn" onClick={() => setAllSteps((value) => !value)}>
            {allSteps ? '收起步骤' : `还有 ${plan.steps.length - STEPS_SHOWN} 步`}
          </button>
        )}
        <p className="plan-held">
          {plan.held.length > 0
            ? `已拦下 ${plan.held.length} 处文件改动，点「按此执行」才做`
            : '点「按此执行」前不会动文件'}
        </p>
        <div className="slip-actions plan-actions">
          <button
            type="button"
            className="btn btn-primary"
            data-plan-primary="true"
            disabled={busy}
            onClick={() => void submit('execute')}
          >
            按此执行
          </button>
          <button
            type="button"
            className="btn"
            data-safe-action="true"
            ref={reviseRef}
            disabled={busy}
            onClick={() => void submit('revise')}
          >
            接着改
          </button>
          <input
            className="slip-reason"
            aria-label="接着改的理由"
            placeholder="说一句要怎么改，可留空"
            value={reason}
            disabled={busy}
            onChange={(event) => setReason(event.target.value)}
            onKeyDown={onReasonKey}
          />
        </div>
        {error !== '' && (
          <p className="slip-error" role="alert">
            {error}
            {lastAction !== '' && (
              <button type="button" className="link-btn" onClick={() => void submit(lastAction)}>
                重试
              </button>
            )}
          </p>
        )}
      </div>
    </section>
  );
}

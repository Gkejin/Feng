import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { allPlans, latestPlanFor, messageOf, planFor, type PlanCardData } from '@host';
import { planSettledHead } from './plan-state';
import { dropPlan, executePlan, revisePlan, useQueue } from './session';

const STEPS_SHOWN = 5;

/**
 * S22 计划卡：点「按此执行」之前写操作一直被后端拦着（计划模式下驱动直接拒）。焦点和回车默认给「接着改」，
 * 不让一路回车就把计划放行。三条路：按此执行、接着改（成员按意见重拆）、不做了（整个不要）。
 * 计划模式那句「计划交给你批了」带着计划编号（planId），定了以后留一行结果：批了的写成员可以动手了。
 * 风重启时还没点头的计划留一张「已失效」，不能再批。
 */
export function PlanCard({
  taskId,
  memberLabel,
  live = true,
  planId = '',
}: {
  taskId: string;
  memberLabel: string;
  live?: boolean;
  planId?: string;
}) {
  const data = useQueue();
  const pinned = planId === '' ? null : (allPlans(data).find((item) => item.id === planId) ?? null);
  const plan: PlanCardData | null =
    planId === ''
      ? planFor(data, taskId)
      : pinned !== null && !pinned.approved && !pinned.revised && pinned.expired !== true
        ? pinned
        : null;
  const latest = planId === '' ? latestPlanFor(data, taskId) : pinned;
  // 这件任务最近那份批了或退回了：从时间线收走；重启后失效的留一张说明。
  const expired = plan === null && latest?.expired === true;
  const settled = plan === null && latest !== null && !expired;
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lastAction, setLastAction] = useState<'' | 'execute' | 'revise' | 'drop'>('');
  const [allSteps, setAllSteps] = useState(false);
  const reviseRef = useRef<HTMLButtonElement>(null);
  const shownId = useRef('');

  useEffect(() => {
    const key = `${taskId}:${planId}`;
    if (shownId.current === key) return;
    shownId.current = key;
    setReason('');
    setBusy(false);
    setError('');
    setLastAction('');
    setAllSteps(false);
  }, [taskId, planId]);

  useEffect(() => {
    reviseRef.current?.focus();
  }, [plan?.id]);

  // 没有任务编号的计划（普通对话里成员报的计划条目）不是等你批的计划：不画。
  if (taskId === '' && planId === '') {
    return null;
  }

  if (settled) {
    // 计划模式那句话下面留一行结果；执行条里的那份照旧收走。
    if (planId === '' || latest === null) return null;
    return (
      <section className="slip plan-card is-settled" aria-label={planSettledHead(latest)}>
        <header className="slip-head">
          <span>{planSettledHead(latest)}</span>
        </header>
      </section>
    );
  }

  if (expired) {
    return (
      <section className="slip plan-card is-settled" aria-label="计划已失效">
        <header className="slip-head">
          <span>已失效 · 风重启过，这个计划没执行</span>
        </header>
        <div className="slip-body">
          <p className="slip-why">{memberLabel === '' ? '这个计划' : `${memberLabel}提出的计划`}</p>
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

  async function submit(action: 'execute' | 'revise' | 'drop'): Promise<void> {
    if (busy || plan === null) return;
    setBusy(true);
    setError('');
    setLastAction(action);
    try {
      if (action === 'execute') {
        await executePlan(plan);
      } else if (action === 'drop') {
        await dropPlan(plan, reason);
      } else {
        await revisePlan(plan, reason);
      }
    } catch (failure: unknown) {
      const what =
        action === 'execute'
          ? '没能按此执行'
          : action === 'drop'
            ? '没能放下这个计划'
            : '没能发出修改意见';
      setError(`${what}：${messageOf(failure)}`);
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
          <button type="button" className="btn" disabled={busy} onClick={() => void submit('drop')}>
            不做了
          </button>
          <input
            className="slip-reason"
            aria-label="接着改或不做的理由"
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

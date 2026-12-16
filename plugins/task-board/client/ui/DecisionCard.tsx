import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  clock,
  messageOf,
  shortPath,
  useHost,
  useMemberLook,
  useService,
  useStore,
  shownSessionId,
  WORKSPACE,
  EMPTY_WORKSPACE_STORE,
} from '@host';
import { resolveTaskBoardDecision } from './decision-command';
import { selectSessionDecisions } from './decision-order';
import { useTaskBoard, type DecisionOptionItem } from './session';

export { selectSessionDecisions } from './decision-order';
export type { DecisionOrderItem } from './decision-order';

const CONFIDENCE: Readonly<Record<string, string>> = {
  certain: '确定',
  likely: '可能',
  unsure: '拿不准',
};

function duration(minutes: number): string {
  if (minutes < 1) return '不到 1 分钟';
  if (minutes < 60) return `约 ${Math.round(minutes)} 分钟`;
  return `约 ${(minutes / 60).toFixed(1)} 小时`;
}

function askInGroup(prefix: string): void {
  const composer = document.querySelector<HTMLTextAreaElement | HTMLInputElement>(
    '[aria-label="消息输入框"]',
  );
  if (composer === null) return;
  composer.focus();
  const prototype =
    composer instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(composer, prefix);
  composer.dispatchEvent(new Event('input', { bubbles: true }));
}

/** S27b 任务级决策门卡：选项三排 + 不预选；可撤项回车直出，不可撤项回车只聚焦按钮。 */
export function DecisionCard({ decisionId }: { decisionId: string }) {
  const host = useHost();
  const board = useTaskBoard();
  const lookOf = useMemberLook(useService(WORKSPACE));
  const decision = board.decisions.find((item) => item.id === decisionId) ?? null;
  const task = board.tasks.find((item) => item.id === decision?.taskId) ?? null;
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [last, setLast] = useState<{ optionId: string; option: DecisionOptionItem } | null>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const shownId = useRef('');

  useEffect(() => {
    if (shownId.current === decisionId) return;
    shownId.current = decisionId;
    setSelected('');
    setBusy(false);
    setError('');
    setLast(null);
  }, [decisionId]);

  if (decision === null || task === null) {
    return null;
  }

  if (decision.status === 'resolved') {
    const picked = decision.options.find((item) => item.id === decision.selectedOptionId);
    return (
      <p className="decision-done" data-kind="decision-done" data-decision={decision.id}>
        定了：{picked?.label ?? '已选的方案'} ·{' '}
        <span>{clock(decision.resolvedAt || decision.createdAt)}</span>
      </p>
    );
  }

  const option = decision.options.find((item) => item.id === selected) ?? null;
  // 查不到提问的成员时不 @ 人，免得发给一个不存在的名字。
  const askerId = task.memberIds[0] ?? '';
  const askerLabel = lookOf(askerId).label.trim();
  const mention = askerLabel !== '' && askerLabel !== askerId ? `@${askerLabel} ` : '';

  async function submit(target: DecisionOptionItem): Promise<void> {
    if (busy || decision === null) return;
    setBusy(true);
    setError('');
    setLast({ optionId: target.id, option: target });
    try {
      await resolveTaskBoardDecision({ decisionId: decision.id, optionId: target.id }, host);
    } catch (failure: unknown) {
      setError(`没能定下来：${messageOf(failure)}`);
    } finally {
      setBusy(false);
    }
  }

  function onKey(event: KeyboardEvent<HTMLElement>): void {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    if (event.target instanceof HTMLButtonElement) return;
    if (option === null) return;
    event.preventDefault();
    if (option.reversible) {
      void submit(option);
    } else {
      primaryRef.current?.focus();
    }
  }

  return (
    <section
      className="slip decision-card"
      data-kind="decision-card"
      data-decision={decision.id}
      aria-label={`等你定：${task.title}`}
      aria-busy={busy}
      onKeyDownCapture={onKey}
    >
      <header className="slip-head">
        <span>等你定</span>
        <span className="slip-head-note" title={task.title}>
          任务：{task.title}
        </span>
      </header>
      <div className="slip-body">
        <p className="decision-question" data-kind="decision-question">
          {decision.question}
        </p>
        <div className="decision-options" role="radiogroup" aria-label="选一个做法">
          {decision.options.map((item) => (
            <label
              key={item.id}
              className={selected === item.id ? 'decision-option is-selected' : 'decision-option'}
            >
              <input
                type="radio"
                name={`decision-${decision.id}`}
                checked={selected === item.id}
                onChange={() => setSelected(item.id)}
              />
              <span className="decision-radio" aria-hidden="true" />
              <span className="decision-text">
                <span className="decision-label">
                  {item.label}
                  {item.recommended && <b className="decision-recommended">推荐</b>}
                </span>
                <span className="decision-cost">
                  {item.files.length === 0 ? '不改文件' : `改 ${item.files.length} 个文件`} ·{' '}
                  {duration(item.estimateMinutes)} ·{' '}
                  <span className={item.reversible ? 'is-ok' : 'is-danger'}>
                    {item.reversible ? '可撤回' : '不可撤回'}
                  </span>{' '}
                  · 把握：{CONFIDENCE[item.confidence] ?? '拿不准'}
                </span>
                {/* 不改文件时上一行已经写了「不改文件」，这里不再重复。 */}
                {item.files.length > 0 && (
                  <span className="decision-files" title={item.files.join('\n')}>
                    {item.files.slice(0, 3).map(shortPath).join('、')}
                    {item.files.length > 3 ? `，另 ${String(item.files.length - 3)} 个` : ''}
                  </span>
                )}
              </span>
            </label>
          ))}
        </div>
        <div className="slip-actions decision-actions">
          <span className="decision-actions-main">
            <button
              type="button"
              className="btn btn-primary"
              ref={primaryRef}
              disabled={busy || option === null}
              aria-describedby={option === null ? hintId : undefined}
              onClick={() => {
                if (option !== null) void submit(option);
              }}
            >
              按这个做
            </button>
            {option === null && (
              <span className="decision-hint" id={hintId}>
                先选一个
              </span>
            )}
          </span>
          <button
            type="button"
            className="link-btn decision-fallback"
            onClick={() => askInGroup(`${mention}关于「${decision.question}」：`)}
          >
            都不合适，回对话里说
          </button>
        </div>
        {error !== '' && (
          <p className="slip-error" role="alert">
            {error}
            {last !== null && (
              <button type="button" className="link-btn" onClick={() => void submit(last.option)}>
                重试
              </button>
            )}
          </p>
        )}
      </div>
    </section>
  );
}

/**
 * 时间线末尾：当前对话挂着的决策门。
 * 未定逐张按提出先后出；已定只取该对话最近一条，放在未定之前。
 * 对话挂不上时只走右栏对话框，这里不按群兜底。
 */
export function DecisionSlot() {
  const board = useTaskBoard();
  const workspace = useStore(useService(WORKSPACE)?.store ?? EMPTY_WORKSPACE_STORE);
  const activeSession = shownSessionId(workspace);
  if (activeSession === '') return null;
  const inSession = (taskId: string): boolean => {
    const task = board.tasks.find((entry) => entry.id === taskId);
    return task?.sessionIds.includes(activeSession) === true;
  };
  const { open, resolved } = selectSessionDecisions(board.decisions, inSession);
  return (
    <>
      {resolved.map((item) => (
        <div key={item.id} className="decision-row">
          <DecisionCard decisionId={item.id} />
        </div>
      ))}
      {open.map((item) => (
        <div key={item.id} className="decision-row">
          <DecisionCard decisionId={item.id} />
        </div>
      ))}
    </>
  );
}

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  APPROVAL_KEYS,
  AWAITING_INPUT_LABEL,
  Icon,
  Keycaps,
  messageOf,
  useNow,
  type ApprovalCard,
  type QuestionField,
} from '@host';
import { decide } from './session';
import { initialAnswers, submittedAnswers, type AnswerValue } from './question-answers';
import {
  choiceRows,
  clampPage,
  firstProblem,
  isChoiceLike,
  isPicked,
  pageLabel,
  pickRow,
  questionSettledHead,
  rowForKey,
  skipText,
  type ChoiceRow,
} from './question-paging';

/** 答完把焦点还给输入框：卡片在时间线里，交完就收走，焦点别掉到页面最上头。 */
const COMPOSER_FIELD = 'textarea.composer-field';

/**
 * 问答卡（走查 99）：成员要你拍板时发来的一组问题，一次只看一题。
 * 选择题每项一个大字母块，按字母键直接挑；推荐项带「推荐」；成员允许时最后一行「其他回答」自己写。
 * 底部「全部发送」一次交所有题，没答完就说清是哪一项并翻过去；设置了静默跳过就写还剩多久。
 */
export function QuestionCard({ card }: { readonly card: ApprovalCard }) {
  const fields = card.questionFields ?? [];
  const total = fields.length;
  const [page, setPage] = useState(0);
  const [answers, setAnswers] = useState<Record<string, AnswerValue>>(() => initialAnswers(fields));
  const [others, setOthers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** 上一次没发出去的是哪个按钮：出错时给「重试」；核对没过的错不给。 */
  const [failedChoice, setFailedChoice] = useState<boolean | null>(null);
  const rowRefs = useRef<(HTMLInputElement | null)[]>([]);
  const otherRef = useRef<HTMLInputElement>(null);
  const focusOther = useRef(false);
  const formId = useId();
  const settled = card.status === 'expired' || card.status === 'withdrawn';
  const now = useNow(!settled && card.skipAt !== undefined);

  // 换了题目先把「其他回答」的框聚焦（刚选上它时）。
  useEffect(() => {
    if (!focusOther.current) return;
    focusOther.current = false;
    otherRef.current?.focus();
  });

  if (settled) {
    return (
      <section
        className="slip question-card is-settled"
        data-approval-id={card.approvalId}
        aria-label={`${questionSettledHead(card)}：${card.title}`}
      >
        <header className="slip-head">
          <span>{questionSettledHead(card)}</span>
        </header>
        <div className="slip-body">
          <p className="slip-why">{card.why}</p>
        </div>
      </section>
    );
  }

  const current = clampPage(page, total);
  const field = fields[current];
  const pager = pageLabel(current, total);
  const countdown = skipText(card.skipAt, now);
  const approveKey = APPROVAL_KEYS.approve[0] ?? '';
  const rejectKey = APPROVAL_KEYS.reject[0] ?? '';

  function turn(next: number): void {
    setPage(clampPage(next, total));
    setError('');
    setFailedChoice(null);
  }

  function choose(target: QuestionField, row: ChoiceRow): void {
    setAnswers((before) => ({
      ...before,
      [target.name]: pickRow(target, before[target.name], row.value),
    }));
    setError('');
    if (row.other && !isPicked(target, answers[target.name], row.value)) focusOther.current = true;
  }

  async function submit(allowed: boolean): Promise<void> {
    if (busy) return;
    let filled: Record<string, AnswerValue> | undefined;
    if (allowed) {
      const problem = firstProblem(fields, answers, others);
      if (problem !== null) {
        setPage(problem.index);
        setError(problem.message);
        setFailedChoice(null);
        return;
      }
      filled = submittedAnswers(fields, answers, others);
    }
    setBusy(true);
    setError('');
    setFailedChoice(null);
    try {
      await decide(card, allowed, '', filled);
      document.querySelector<HTMLTextAreaElement>(COMPOSER_FIELD)?.focus();
    } catch (failure: unknown) {
      setError(`没能把${allowed ? '答案' : '「不答」'}发出去：${messageOf(failure)}`);
      setFailedChoice(allowed);
    } finally {
      setBusy(false);
    }
  }

  function onKey(event: KeyboardEvent<HTMLElement>): void {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey) return;
    const combo = `${event.altKey ? 'Alt+' : ''}${
      event.key.length === 1 ? event.key.toUpperCase() : event.key
    }`;
    if (event.altKey && APPROVAL_KEYS.approve.includes(combo)) {
      event.preventDefault();
      void submit(true);
      return;
    }
    if (event.altKey && APPROVAL_KEYS.reject.includes(combo)) {
      event.preventDefault();
      void submit(false);
      return;
    }
    if (event.key === 'PageDown' || event.key === 'PageUp') {
      if (total <= 1) return;
      event.preventDefault();
      turn(current + (event.key === 'PageDown' ? 1 : -1));
      return;
    }
    // 字母键挑选项：在写字的框里打字时不算。
    const target = event.target;
    const typing =
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLInputElement && target.type !== 'radio' && target.type !== 'checkbox');
    if (typing || field === undefined || !isChoiceLike(field) || busy) return;
    const rows = choiceRows(field);
    const index = rowForKey(event.key, rows, { alt: event.altKey });
    const row = rows[index];
    if (row === undefined) return;
    event.preventDefault();
    choose(field, row);
    rowRefs.current[index]?.focus();
  }

  return (
    <section
      className="slip question-card"
      id={`slip-${card.approvalId}`}
      data-approval-id={card.approvalId}
      aria-label={`${AWAITING_INPUT_LABEL}：${card.title}`}
      aria-busy={busy}
      onKeyDown={onKey}
    >
      <header className="slip-head">
        <span>{AWAITING_INPUT_LABEL}</span>
        {countdown !== '' && <span className="slip-head-note">{countdown}</span>}
      </header>
      <div className="slip-body">
        <p className="slip-why">{card.why}</p>
        {field !== undefined && (
          <QuestionPage
            key={field.name}
            id={`${formId}-${field.name}`}
            field={field}
            value={answers[field.name]}
            other={others[field.name] ?? ''}
            disabled={busy}
            rowRefs={rowRefs}
            otherRef={otherRef}
            onPick={(row) => choose(field, row)}
            onValue={(value) => {
              setAnswers((before) => ({ ...before, [field.name]: value }));
              setError('');
            }}
            onOther={(value) => {
              setOthers((before) => ({ ...before, [field.name]: value }));
              setError('');
            }}
          />
        )}
        {pager !== null && (
          <nav className="question-pager" aria-label="翻题">
            <button
              type="button"
              className="icon-btn question-prev"
              aria-label="上一项"
              aria-keyshortcuts="PageUp"
              disabled={current === 0}
              onClick={() => turn(current - 1)}
            >
              <Icon name="chevronRight" small />
            </button>
            <span aria-live="polite">{pager}</span>
            <button
              type="button"
              className="icon-btn"
              aria-label="下一项"
              aria-keyshortcuts="PageDown"
              disabled={current === total - 1}
              onClick={() => turn(current + 1)}
            >
              <Icon name="chevronRight" small />
            </button>
          </nav>
        )}
        <div className="slip-actions">
          <button
            type="button"
            className="btn btn-primary"
            aria-keyshortcuts={approveKey === '' ? undefined : approveKey}
            disabled={busy}
            onClick={() => void submit(true)}
          >
            {total > 1 ? '全部发送' : '发送'}
            {approveKey === '' ? null : <Keycaps shortcut={approveKey} decorative />}
          </button>
          <button
            type="button"
            className="btn"
            data-safe-action="true"
            aria-keyshortcuts={rejectKey === '' ? undefined : rejectKey}
            disabled={busy}
            onClick={() => void submit(false)}
          >
            不答
            {rejectKey === '' ? null : <Keycaps shortcut={rejectKey} decorative />}
          </button>
        </div>
        {error !== '' && (
          <p className="slip-error" role="alert">
            {error}
            {failedChoice !== null && (
              <button type="button" className="link-btn" onClick={() => void submit(failedChoice)}>
                重试
              </button>
            )}
          </p>
        )}
      </div>
    </section>
  );
}

/** 当前这一题：选择、是非题列成一块块；文字、数字题一个框。 */
function QuestionPage({
  id,
  field,
  value,
  other,
  disabled,
  rowRefs,
  otherRef,
  onPick,
  onValue,
  onOther,
}: {
  readonly id: string;
  readonly field: QuestionField;
  readonly value: AnswerValue | undefined;
  readonly other: string;
  readonly disabled: boolean;
  readonly rowRefs: { current: (HTMLInputElement | null)[] };
  readonly otherRef: { current: HTMLInputElement | null };
  readonly onPick: (row: ChoiceRow) => void;
  readonly onValue: (value: AnswerValue) => void;
  readonly onOther: (value: string) => void;
}) {
  const noteId = `${id}-note`;
  const multiple = field.kind === 'choice' && field.multiple === true;
  const rows = isChoiceLike(field) ? choiceRows(field) : [];
  const otherPicked = rows.some((row) => row.other && isPicked(field, value, row.value));
  return (
    <fieldset className="question" disabled={disabled}>
      <legend className="question-title">
        {field.title}
        {multiple && <span className="question-tag">可多选</span>}
        {!field.required && <span className="question-tag">可不答</span>}
      </legend>
      {field.description !== undefined && (
        <p id={noteId} className="question-note">
          {field.description}
        </p>
      )}
      {rows.length > 0 ? (
        <div
          className="question-options"
          role={multiple ? 'group' : 'radiogroup'}
          aria-label={field.title}
          aria-describedby={field.description === undefined ? undefined : noteId}
        >
          {rows.map((row, index) => {
            const picked = isPicked(field, value, row.value);
            return (
              <label
                key={row.value}
                className={picked ? 'question-option is-picked' : 'question-option'}
                data-letter={row.letter}
              >
                <input
                  ref={(node) => {
                    rowRefs.current[index] = node;
                  }}
                  className="question-input"
                  type={multiple ? 'checkbox' : 'radio'}
                  name={id}
                  checked={picked}
                  onChange={() => onPick(row)}
                />
                <span className="question-letter" aria-hidden="true">
                  {row.letter}
                </span>
                <span className="question-text">
                  <span className="question-label">{row.label}</span>
                  {row.description !== undefined && (
                    <span className="question-desc">{row.description}</span>
                  )}
                </span>
                {row.recommended && <span className="question-tag">推荐</span>}
                <span className="question-check" aria-hidden="true">
                  {picked ? <Icon name="check" small /> : null}
                </span>
              </label>
            );
          })}
          {otherPicked && (
            <input
              ref={otherRef}
              className="field-input question-other"
              aria-label={`${field.title}：自己写的回答`}
              placeholder="写下你的回答"
              value={other}
              onChange={(event) => onOther(event.target.value)}
            />
          )}
        </div>
      ) : (
        <input
          className="field-input question-answer"
          aria-label={field.title}
          aria-describedby={field.description === undefined ? undefined : noteId}
          inputMode={field.kind === 'text' ? undefined : 'decimal'}
          value={typeof value === 'string' || typeof value === 'number' ? String(value) : ''}
          onChange={(event) => onValue(event.target.value)}
        />
      )}
    </fieldset>
  );
}

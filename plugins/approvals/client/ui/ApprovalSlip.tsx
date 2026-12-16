import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  APPROVAL_KEYS,
  AWAITING_INPUT_LABEL,
  baseName,
  Icon,
  Keycaps,
  messageOf,
  shortPath,
  useNow,
  type ApprovalCard,
} from '@host';
import { decide } from './session';
import { hasSubmissionFields } from './fields';
import { QuestionCard } from './QuestionCard';
import { questionSettledHead, skipText, yesNoField } from './question-paging';
import { SlipEdit } from './SlipEdit';
import { slipConfirm, slipNotes } from './slip-confirm';

const COMMAND_LINES = 3;
const PATHS_SHOWN = 3;

/** 已经没人等的签条顶上那句：成员不等了（已取消）、成员退出、风重启三种说法。 */
function settledHead(status: string, restarted: boolean): string {
  if (status === 'withdrawn') return '已取消 · 成员不等了，这一步没做';
  return restarted ? '已失效 · 风重启过，这一步没做' : '已失效 · 成员退出了，这一步没做';
}

/**
 * 审批签条：成员要做的那一步停在这里等你定。一屏给齐五样——为什么、不批会怎样和替代做法、原始命令、
 * 动哪些路径、在哪个工作副本、能不能撤。默认焦点不放在「允许」上；回车只落安全动作，
 * Alt+A / Alt+R 才允许 / 不允许；不可撤的删除、推送、改配置先就地复述后果再让你点一次。
 */
export function ApprovalSlip({
  card,
  title,
  status = '',
  expiredBy = '',
  kind = '',
}: {
  card: ApprovalCard | null;
  title: string;
  /** 卡不在手上时照时间线记的状态画：已失效、已取消的不再说「还在路上」。 */
  status?: string;
  expiredBy?: string;
  /** 时间线那一步的种类：question 是成员问你问题，卡没到时也说「需要您的输入」。 */
  kind?: string;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lastChoice, setLastChoice] = useState<boolean | null>(null);
  const [allLines, setAllLines] = useState(false);
  const [allMerged, setAllMerged] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const stayRef = useRef<HTMLButtonElement>(null);
  const now = useNow(
    card !== null &&
      card.category === 'question' &&
      card.skipAt !== undefined &&
      card.status === 'pending',
  );
  const shownId = useRef('');

  const approvalId = card?.approvalId ?? '';
  // 同一张卡因状态事件重渲染时别把正在写的理由洗掉；换了卡才整组重置。
  useEffect(() => {
    if (shownId.current === approvalId) {
      return;
    }
    shownId.current = approvalId;
    setReason('');
    setBusy(false);
    setError('');
    setLastChoice(null);
    setAllLines(false);
    setAllMerged(false);
    setConfirmOpen(false);
  }, [approvalId, card]);

  useEffect(() => {
    if (confirmOpen) {
      stayRef.current?.focus();
    }
  }, [confirmOpen]);

  if (card === null) {
    const gone = status === 'expired' || status === 'withdrawn';
    const head = gone
      ? settledHead(status, expiredBy === 'restart')
      : kind === 'question'
        ? AWAITING_INPUT_LABEL
        : '等你批准';
    return (
      <section className={gone ? 'slip is-settled' : 'slip'} aria-label={`${head}：${title}`}>
        <header className="slip-head">
          <span>{head}</span>
        </header>
        <div className="slip-body">
          <p className="slip-why">{title}</p>
          {!gone && <p className="slip-note">审批单还在路上，一两秒就到。</p>}
        </div>
      </section>
    );
  }

  // 成员问你几个问题（问答卡）：一次看一题、按字母挑、全部发送，另画一张。
  // 只问一个没写题目的是非（问题就在第一行）仍是这张签条，「同意」就把那一栏答成「是」。
  const yesNo = card.category === 'question' ? yesNoField(card.questionFields ?? []) : null;
  if (card.category === 'question' && (card.questionFields ?? []).length > 0 && yesNo === null) {
    return <QuestionCard key={card.approvalId} card={card} />;
  }

  const isDelete = card.category === 'delete';
  // 成员只问同不同意：同一张签条，按钮说「同意」「不同意」；问题已经写在第一行，不再列命令、路径和工作副本。
  const asking = card.category === 'question';
  const irreversible = !card.reversible;
  // 删除、推送、改配置不可撤时，批准前先就地复述后果再点一次；别的卡直接批。
  const confirm = slipConfirm(card, shortPath);
  const complete = hasSubmissionFields(card);
  const merged = card.merged ?? 1;
  const mergedItems = card.mergedItems ?? [{ command: card.command, paths: card.paths }];
  const shownItems = allMerged ? mergedItems : mergedItems.slice(0, 3);
  const settled = card.status === 'expired' || card.status === 'withdrawn';
  const headWord = settled
    ? asking
      ? questionSettledHead(card)
      : settledHead(card.status, card.restarted === true)
    : isDelete && irreversible
      ? '等你批准 · 删除'
      : asking
        ? AWAITING_INPUT_LABEL
        : '等你批准';
  const primaryWord =
    merged > 1
      ? isDelete
        ? `删除这 ${merged} 件`
        : `允许执行这 ${merged} 件`
      : isDelete
        ? '允许删除'
        : asking
          ? '同意'
          : '允许执行';
  const lines = card.command.split('\n');
  const shownLines = allLines ? lines : lines.slice(0, COMMAND_LINES);
  const approveKey = APPROVAL_KEYS.approve[0] ?? '';
  const rejectKey = APPROVAL_KEYS.reject[0] ?? '';
  // 到点会静默跳过的问答卡写还剩多久；设置是 0 时卡上没有 skipAt，不写。
  const countdown = asking ? skipText(card.skipAt, now) : '';

  async function submit(allowed: boolean): Promise<void> {
    if (card === null || busy) {
      return;
    }
    setBusy(true);
    setError('');
    setLastChoice(allowed);
    setConfirmOpen(false);
    try {
      await decide(
        card,
        allowed,
        allowed ? '' : reason,
        allowed && yesNo !== null ? { [yesNo.name]: true } : undefined,
      );
    } catch (failure: unknown) {
      // 报错跟按钮走：「没能把<按钮上的字>发出去」。
      const verb = asking
        ? allowed
          ? '「同意」'
          : '「不同意」'
        : allowed
          ? `「${primaryWord}」`
          : '「不允许」';
      setError(`没能把${verb}发出去：${messageOf(failure)}`);
    } finally {
      setBusy(false);
    }
  }

  function onReasonKey(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit(false);
    }
  }

  // 焦点在签条里：Alt+A / Alt+R 允许 / 不允许；停在允许按钮上按回车也只走安全动作。
  function onSlipKey(event: KeyboardEvent<HTMLElement>): void {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey) {
      return;
    }
    const combo = `${event.altKey ? 'Alt+' : ''}${
      event.key.length === 1 ? event.key.toUpperCase() : event.key
    }`;
    if (event.altKey && APPROVAL_KEYS.approve.includes(combo)) {
      event.preventDefault();
      if (confirm !== null) {
        setConfirmOpen(true);
        setError('');
      } else {
        void submit(true);
      }
      return;
    }
    if (event.altKey && APPROVAL_KEYS.reject.includes(combo)) {
      event.preventDefault();
      void submit(false);
      return;
    }
    if (
      APPROVAL_KEYS.safe.includes(event.key) &&
      event.target instanceof HTMLButtonElement &&
      event.target.dataset['approve'] === 'true'
    ) {
      event.preventDefault();
      void submit(false);
    }
  }

  return (
    <section
      className={settled ? 'slip is-settled' : isDelete && irreversible ? 'slip is-danger' : 'slip'}
      id={`slip-${card.approvalId}`}
      data-approval-id={card.approvalId}
      aria-label={`${headWord}：${card.title}`}
      aria-busy={busy}
      onKeyDown={onSlipKey}
    >
      <header className="slip-head">
        <span>
          {headWord}
          {!settled && merged > 1 ? ` · ${merged} 件相同动作` : ''}
        </span>
        <span className="slip-head-note">
          {settled
            ? ''
            : asking
              ? countdown
              : merged > 1
                ? card.paths.length > 0
                  ? `${merged} 件，涉及 ${card.paths.length} 个文件`
                  : `${merged} 件`
                : card.paths.length > 0
                  ? `${isDelete ? '删' : '改'} ${card.paths.length} 个文件`
                  : ''}
        </span>
      </header>
      <div className="slip-body">
        <p className="slip-why">{card.why}</p>
        {!settled && card.readOnlyExited === true && (
          <p className="slip-note">已经允许改文件了，这一步还要你批准</p>
        )}
        {!settled &&
          slipNotes(card).map((note) => (
            <p key={note} className="slip-note">
              {note}
            </p>
          ))}
        {!asking && merged > 1 ? (
          <>
            <ul className="slip-merged">
              {shownItems.map((item, index) => (
                <li key={`${index}-${item.command}`}>
                  <code>{item.command}</code>
                  {item.paths.length > 0 && (
                    <span title={item.paths.join('\n')}>
                      {item.paths.slice(0, PATHS_SHOWN).map(shortPath).join('、')}
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {mergedItems.length > 3 && (
              <button
                type="button"
                className="link-btn"
                onClick={() => setAllMerged((value) => !value)}
              >
                {allMerged ? '收起' : `还有 ${mergedItems.length - 3} 件`}
              </button>
            )}
          </>
        ) : (
          !asking && (
            <>
              <pre className="slip-cmd">{shownLines.join('\n')}</pre>
              {lines.length > COMMAND_LINES && (
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setAllLines((value) => !value)}
                >
                  {allLines ? '收起命令' : `展开全部 ${lines.length} 行`}
                </button>
              )}
            </>
          )
        )}
        {!asking && (
          <div className="slip-facts">
            {card.paths.length > 0 && (
              <span title={card.paths.join('\n')}>
                <Icon name="file" small />
                {isDelete ? '删除 ' : ''}
                {card.paths.slice(0, PATHS_SHOWN).map(shortPath).join('、')}
                {card.paths.length > PATHS_SHOWN
                  ? `，另 ${String(card.paths.length - PATHS_SHOWN)} 个`
                  : ''}
              </span>
            )}
            {card.workCopy !== '' && (
              <span title={card.workCopy}>
                <Icon name="branch" small />
                改在 {baseName(card.workCopy)}
              </span>
            )}
            {!settled &&
              (card.reversible ? (
                <span className="is-ok">
                  <Icon name="undo" small />
                  可撤回
                </span>
              ) : (
                <span className="is-danger">
                  <Icon name="alert" small />
                  不可撤回
                </span>
              ))}
          </div>
        )}
        {complete && !settled && (
          <div className="slip-actions">
            {/* 键位写在按钮上看得见，读屏经 aria-keyshortcuts 念；按钮名照旧只是那几个字。 */}
            <button
              type="button"
              className={irreversible ? 'btn btn-danger' : 'btn btn-primary'}
              data-approve="true"
              aria-keyshortcuts={approveKey === '' ? undefined : approveKey}
              disabled={busy}
              onClick={() => {
                if (confirm !== null) {
                  setConfirmOpen(true);
                  setError('');
                  return;
                }
                void submit(true);
              }}
            >
              {primaryWord}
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
              {asking ? '不同意' : '不允许'}
              {rejectKey === '' ? null : <Keycaps shortcut={rejectKey} decorative />}
            </button>
            <input
              className="slip-reason"
              aria-label={asking ? '不同意的理由' : '不允许的理由'}
              placeholder={
                asking
                  ? '不同意的话说一句理由，会发给成员，可留空'
                  : '说一句理由，会发给成员，可留空'
              }
              value={reason}
              disabled={busy}
              onChange={(event) => setReason(event.target.value)}
              onKeyDown={onReasonKey}
            />
            {!asking && (
              <SlipEdit
                key={card.approvalId}
                card={card}
                busy={busy}
                onBusy={setBusy}
                onSent={() => setConfirmOpen(false)}
              />
            )}
          </div>
        )}
        {confirmOpen && confirm !== null && (
          <div className="slip-confirm" role="group" aria-label={confirm.label}>
            <span title={card.paths.join('\n')}>{confirm.text}</span>
            <button
              type="button"
              className="btn btn-danger"
              title={confirm.actionTitle}
              disabled={busy}
              onClick={() => void submit(true)}
            >
              {confirm.action}
            </button>
            <button
              type="button"
              className="btn"
              data-safe-action="true"
              ref={stayRef}
              disabled={busy}
              onClick={() => setConfirmOpen(false)}
            >
              {confirm.stay}
            </button>
          </div>
        )}
        {error !== '' && (
          <p className="slip-error" role="alert">
            {error}
            {lastChoice !== null && (
              <button type="button" className="link-btn" onClick={() => void submit(lastChoice)}>
                重试
              </button>
            )}
          </p>
        )}
      </div>
    </section>
  );
}

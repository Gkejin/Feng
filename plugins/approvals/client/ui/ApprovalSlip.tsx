import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  APPROVAL_KEYS,
  baseName,
  Icon,
  Keycaps,
  messageOf,
  Popover,
  shortPath,
  type ApprovalCard,
} from '@host';
import { decide, editThenResubmit } from './session';
import { EDIT_CHOICES, hasSubmissionFields, splitPaths, type EditChoice } from './fields';
import { QuestionForm } from './QuestionForm';
import { initialAnswers, submittedAnswers, type AnswerValue } from './question-answers';
import { slipConfirm, slipNotes } from './slip-confirm';
import { questionAnswers } from '@feng/contracts';

const COMMAND_LINES = 3;
const PATHS_SHOWN = 3;

/** 已经没人等的签条顶上那句：成员不等了（已取消）、成员退出、风重启三种说法。 */
function settledHead(status: string, restarted: boolean): string {
  if (status === 'withdrawn') return '已取消 · 成员不等了，这一步没做';
  return restarted ? '已失效 · 风重启过，这一步没做' : '已失效 · 成员退出了，这一步没做';
}

interface PendingEdit {
  readonly option: EditChoice;
  readonly patch: Record<string, unknown>;
  readonly detail: string;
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
}: {
  card: ApprovalCard | null;
  title: string;
  /** 卡不在手上时照时间线记的状态画：已失效、已取消的不再说「还在路上」。 */
  status?: string;
  expiredBy?: string;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lastChoice, setLastChoice] = useState<boolean | null>(null);
  const [allLines, setAllLines] = useState(false);
  const [allMerged, setAllMerged] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [choice, setChoice] = useState<EditChoice | ''>('');
  const [pathValue, setPathValue] = useState('');
  const [paramValue, setParamValue] = useState('');
  const [files, setFiles] = useState<readonly string[]>([]);
  const [editError, setEditError] = useState('');
  const [lastEdit, setLastEdit] = useState<PendingEdit | null>(null);
  const [answers, setAnswers] = useState<Record<string, AnswerValue>>({});
  const [others, setOthers] = useState<Record<string, string>>({});
  const stayRef = useRef<HTMLButtonElement>(null);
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
    setEditOpen(false);
    setChoice('');
    setEditError('');
    setLastEdit(null);
    setAnswers(initialAnswers(card?.questionFields ?? []));
    setOthers({});
    if (card !== null) {
      setPathValue(card.paths.join('、'));
      setParamValue(card.command);
      setFiles(card.paths);
    }
  }, [approvalId, card]);

  useEffect(() => {
    if (confirmOpen) {
      stayRef.current?.focus();
    }
  }, [confirmOpen]);

  if (card === null) {
    const gone = status === 'expired' || status === 'withdrawn';
    return (
      <section
        className={gone ? 'slip is-settled' : 'slip'}
        aria-label={`${gone ? settledHead(status, expiredBy === 'restart') : '等你批准'}：${title}`}
      >
        <header className="slip-head">
          <span>{gone ? settledHead(status, expiredBy === 'restart') : '等你批准'}</span>
        </header>
        <div className="slip-body">
          <p className="slip-why">{title}</p>
          {!gone && <p className="slip-note">审批单还在路上，一两秒就到。</p>}
        </div>
      </section>
    );
  }

  const isDelete = card.category === 'delete';
  // 成员问你一个问题：同一张签条，按钮说「同意」「不同意」；问题已经写在第一行，不再列命令、路径和工作副本。
  const asking = card.category === 'question';
  const fields = asking ? (card.questionFields ?? []) : [];
  const irreversible = !card.reversible;
  // 删除、推送、改配置不可撤时，批准前先就地复述后果再点一次；别的卡直接批。
  const confirm = slipConfirm(card, shortPath);
  const complete = hasSubmissionFields(card);
  const merged = card.merged ?? 1;
  const mergedItems = card.mergedItems ?? [{ command: card.command, paths: card.paths }];
  const shownItems = allMerged ? mergedItems : mergedItems.slice(0, 3);
  const settled = card.status === 'expired' || card.status === 'withdrawn';
  const headWord = settled
    ? settledHead(card.status, card.restarted === true)
    : isDelete && irreversible
      ? '等你批准 · 删除'
      : asking
        ? '成员问你'
        : '等你批准';
  const primaryWord =
    merged > 1
      ? isDelete
        ? `删除这 ${merged} 件`
        : `允许执行这 ${merged} 件`
      : isDelete
        ? '允许删除'
        : asking
          ? fields.length > 0
            ? '交回答案'
            : '同意'
          : '允许执行';
  const lines = card.command.split('\n');
  const shownLines = allLines ? lines : lines.slice(0, COMMAND_LINES);
  const approveKey = APPROVAL_KEYS.approve[0] ?? '';
  const rejectKey = APPROVAL_KEYS.reject[0] ?? '';

  async function submit(allowed: boolean): Promise<void> {
    if (card === null || busy) {
      return;
    }
    // 回答问题：先按成员给的表单核一遍，没答完就留在这张卡上说清差哪栏，不发出去。
    let filled: Record<string, AnswerValue> | undefined;
    if (allowed && fields.length > 0) {
      filled = submittedAnswers(fields, answers, others);
      const checked = questionAnswers(fields, filled);
      if (!checked.ok) {
        setError(checked.reason);
        return;
      }
    }
    setBusy(true);
    setError('');
    setLastChoice(allowed);
    setConfirmOpen(false);
    try {
      await decide(card, allowed, allowed ? '' : reason, filled);
    } catch (failure: unknown) {
      // 带表单的提问卡按钮叫「交回答案」「不答」，报错跟按钮走：「没能把<按钮上的字>发出去」。
      const verb = asking
        ? fields.length > 0
          ? allowed
            ? '答案'
            : '「不答」'
          : allowed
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

  function patchFor(): PendingEdit | null {
    if (choice === '') {
      return null;
    }
    if (choice === '改路径') {
      const paths = splitPaths(pathValue);
      return paths.length > 0
        ? {
            option: choice,
            patch: { option: choice, paths },
            detail: `把位置换成 ${paths.join('、')}`,
          }
        : null;
    }
    if (choice === '改参数') {
      const command = paramValue.trim();
      return command !== ''
        ? { option: choice, patch: { option: choice, command }, detail: `把命令换成 ${command}` }
        : null;
    }
    return files.length > 0
      ? {
          option: choice,
          patch: { option: choice, paths: [...files] },
          detail: `只动 ${files.join('、')}`,
        }
      : null;
  }

  async function submitEdit(edit: PendingEdit): Promise<void> {
    if (card === null || busy) {
      return;
    }
    setBusy(true);
    setEditError('');
    setLastEdit(edit);
    try {
      await editThenResubmit(card, edit.patch, `改一下再来：${edit.detail}`);
      setEditOpen(false);
      setChoice('');
      setConfirmOpen(false);
    } catch (failure: unknown) {
      setEditError(`没能发出修改要求：${messageOf(failure)}`);
    } finally {
      setBusy(false);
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
          {asking || settled
            ? ''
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
        {fields.length > 0 && !settled && (
          <QuestionForm
            fields={fields}
            answers={answers}
            others={others}
            disabled={busy}
            onChange={(name, value) => setAnswers((current) => ({ ...current, [name]: value }))}
            onOtherChange={(name, value) => setOthers((current) => ({ ...current, [name]: value }))}
          />
        )}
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
              {asking ? (fields.length > 0 ? '不答' : '不同意') : '不允许'}
              {rejectKey === '' ? null : <Keycaps shortcut={rejectKey} decorative />}
            </button>
            <input
              className="slip-reason"
              aria-label={
                asking ? (fields.length > 0 ? '不答的理由' : '不同意的理由') : '不允许的理由'
              }
              placeholder={
                asking
                  ? fields.length > 0
                    ? '不答的话说一句为什么，会发给成员，可留空'
                    : '不同意的话说一句理由，会发给成员，可留空'
                  : '说一句理由，会发给成员，可留空'
              }
              value={reason}
              disabled={busy}
              onChange={(event) => setReason(event.target.value)}
              onKeyDown={onReasonKey}
            />
            {!asking && (
              <Popover.Root
                open={editOpen}
                onOpenChange={(open) => {
                  setEditOpen(open);
                  if (!open) {
                    setChoice('');
                    setEditError('');
                  }
                }}
              >
                <Popover.Trigger asChild>
                  <button type="button" className="link-btn" disabled={busy}>
                    改一步再批准
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    className="popover slip-edit-popover"
                    side="top"
                    align="end"
                    sideOffset={8}
                    collisionPadding={8}
                  >
                    {choice === '' ? (
                      <div className="slip-edit-options">
                        {EDIT_CHOICES.map((item) => (
                          <button
                            key={item.value}
                            type="button"
                            className="slip-edit-option"
                            onClick={() => setChoice(item.value)}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="slip-edit-form">
                        {choice === '改路径' && (
                          <input
                            className="field-input slip-edit-input"
                            aria-label="新的位置"
                            value={pathValue}
                            onChange={(event) => setPathValue(event.target.value)}
                          />
                        )}
                        {choice === '改参数' && (
                          <input
                            className="field-input slip-edit-input"
                            aria-label="新的命令"
                            value={paramValue}
                            onChange={(event) => setParamValue(event.target.value)}
                          />
                        )}
                        {choice === '缩小到指定文件' &&
                          (card.paths.length > 0 ? (
                            <ul className="slip-edit-files">
                              {card.paths.map((path) => (
                                <li key={path}>
                                  <label>
                                    <input
                                      type="checkbox"
                                      checked={files.includes(path)}
                                      onChange={(event) =>
                                        setFiles(
                                          event.target.checked
                                            ? [...files, path]
                                            : files.filter((item) => item !== path),
                                        )
                                      }
                                    />
                                    <span title={path}>{shortPath(path)}</span>
                                  </label>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="slip-edit-hint">这一步没有列出文件</p>
                          ))}
                        <p className="slip-edit-hint">这次先不批，成员按你改的重新申请，还要你批</p>
                        <div className="slip-edit-buttons">
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={busy || patchFor() === null}
                            onClick={() => {
                              const edit = patchFor();
                              if (edit !== null) {
                                void submitEdit(edit);
                              }
                            }}
                          >
                            按这个重来
                          </button>
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => {
                              setChoice('');
                              setEditOpen(false);
                            }}
                          >
                            不改了
                          </button>
                        </div>
                      </div>
                    )}
                    {editError !== '' && (
                      <p className="slip-error" role="alert">
                        {editError}
                        {lastEdit !== null && (
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => void submitEdit(lastEdit)}
                          >
                            重试
                          </button>
                        )}
                      </p>
                    )}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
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

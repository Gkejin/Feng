import { useId, useMemo, useRef, useState } from 'react';
import { explainError } from '@feng/contracts';
import {
  CHAT_COMPOSER,
  elapsed,
  ErrorNextSteps,
  Icon,
  messageOf,
  PathLink,
  Popover,
  shortPath,
  TOOL_ICONS,
  useDisclosure,
  useHost,
  useNow,
  useService,
  useVirtualizer,
  type WorkBlock,
} from '@host';
import {
  DETERMINACY_WORDS,
  describeWork,
  durationText,
  failedStepSummary,
  failureReason,
  hadFailure,
  groupSteps,
  planStateText,
  stepDuration,
  stepStateText,
  shouldCollapse,
  showStepTime,
  summaryWithDeterminacy,
  type StepRow,
  type StepView,
  type WorkStatus,
} from './work';
import {
  DETAIL_HINTS,
  DETAIL_LABELS,
  DETAIL_ORDER,
  setDetail,
  useDeterminacy,
  useDetail,
} from './session';
import { rerunSender } from './rerun-sender';

const MAX_LINES = 2000;
const VIRTUAL_FROM = 200;
const LINE_HEIGHT = 20;
const HAN = /[一-鿿]/u;
const PATHS = /'[^']*'|"[^"]*"|[A-Za-z]:\\\S*/gu;
/** 认不出的报错给的那份通用指引：认不出时不说「暂时无法识别」，改写成员实际报的错。 */
const UNKNOWN_GUIDANCE = explainError('');

/**
 * 原因换成人话：去掉引号里的和盘符开头的路径后还有中文的照写；「没能重跑：英文报错」这种只换冒号
 * 后面那段；英文报错先认常见的，认不出就写「出了没认出来的错」，不往界面上贴原文。
 */
function plainReason(raw: unknown, empty = '原因不明'): string {
  const text = messageOf(raw)
    .trim()
    .replace(/[。.！!？?；;，,]+$/u, '');
  if (text === '') return empty;
  const cut = text.indexOf('：');
  if (cut > 0 && HAN.test(text.slice(0, cut).replace(PATHS, ''))) {
    // 冒号前的人话留着，只换后面那段；「（原因：…）」收尾的右括号也留着。
    const tail = text.slice(cut + 1);
    const close = /[）)」]*$/u.exec(tail)?.[0] ?? '';
    return text.slice(0, cut + 1) + plainReason(tail.slice(0, tail.length - close.length)) + close;
  }
  const bare = text.replace(PATHS, '').trim();
  if (HAN.test(bare)) return text;
  const plain = messageOf(bare);
  return HAN.test(plain) ? plain : '出了没认出来的错';
}

/** 重跑没发出去的那句；下一步是紧跟着的「重试」按钮，句子里不再重复。 */
export function rerunFailureText(what: string, failure: unknown): string {
  return `${what}：${plainReason(failure)}。`;
}

/** 超过 200 行只渲染看得见的那些行；块还是同一块，内容没有丢。 */
function VirtualLines({ lines }: { lines: readonly string[] }) {
  const parent = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => parent.current,
    estimateSize: () => LINE_HEIGHT,
    overscan: 8,
  });
  return (
    <div ref={parent} className="evidence-block evidence-virtual">
      <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
        {virtualizer.getVirtualItems().map((item) => (
          <div
            key={item.key}
            className="evidence-line"
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: 'translateY(' + item.start + 'px)',
            }}
          >
            {lines[item.index] ?? ''}
          </div>
        ))}
      </div>
    </div>
  );
}

/** 证据面的原始输出：留头 8 行、尾 3 行，中间写「省略 N 行」，点了就地看全部（最多 2000 行）。 */
function Output({ value }: { value: string }) {
  const [all, setAll] = useState(false);
  const lines = value.split('\n');
  if (all) {
    const clipped = lines.length > MAX_LINES;
    const shown = clipped ? lines.slice(-MAX_LINES) : lines;
    return (
      <>
        {clipped && <p className="evidence-note">只显示最后 {MAX_LINES} 行，更早的没显示</p>}
        {shown.length > VIRTUAL_FROM ? (
          <VirtualLines lines={shown} />
        ) : (
          <pre className="evidence-block">{shown.join('\n')}</pre>
        )}
      </>
    );
  }
  if (lines.length <= 12) {
    return <pre className="evidence-block">{value}</pre>;
  }
  return (
    <pre className="evidence-block">
      {lines.slice(0, 8).join('\n')}
      {'\n'}
      <button type="button" className="link-btn" onClick={() => setAll(true)}>
        … 省略 {lines.length - 11} 行（看全部）
      </button>
      {'\n'}
      {lines.slice(-3).join('\n')}
    </pre>
  );
}

/**
 * 没成那一步的一等动作与整轮重跑；浮层不等网络，发不出去就地留着让人重试。
 * 好几步没成时按钮同名，读屏靠 titleId 指到这一步的标题分清是哪一步。
 */
function FailedActions({
  step,
  sessionId,
  titleId,
}: {
  step: StepView;
  sessionId: string;
  titleId: string;
}) {
  const host = useHost();
  const composer = useService(CHAT_COMPOSER);
  // 按这一步的输出分出人话；输出空着就按标题分。认不出时照写成员实际报的错（走查第 6 条），
  // 连输出都没有才给「操作没有完成」那句通用话。
  const guidance = explainError(step.output === '' ? step.title : step.output);
  const reason = failureReason(step);
  const known = guidance.title !== UNKNOWN_GUIDANCE.title;
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<'' | 'path' | 'param' | 'files'>('');
  const [path, setPath] = useState(step.paths[0] ?? '');
  const [param, setParam] = useState(step.command);
  const [files, setFiles] = useState<readonly string[]>(step.paths);
  const [error, setError] = useState('');
  const [lastPatch, setLastPatch] = useState<Record<string, unknown> | null>(null);
  // 两种重跑共用一道闸：上一次没回话时再点不发，这段时间按钮灰掉。
  const sender = useMemo(() => rerunSender((payload) => host.backend.command(payload)), [host]);
  const [rerunning, setRerunning] = useState(false);

  const patchOf = (): Record<string, unknown> => {
    if (choice === 'path') {
      return { path, text: step.command };
    }
    if (choice === 'param') {
      return { text: param };
    }
    return { paths: [...files] };
  };
  const fail = (what: string, failure: unknown): void => {
    host.log.error(what, failure);
    setError(rerunFailureText(what, failure));
  };
  const rerun = async (patch: Record<string, unknown>): Promise<void> => {
    const sent = sender.rerun(sessionId, step.id, patch);
    if (sent === null) return;
    setError('');
    setLastPatch(patch);
    setRerunning(true);
    try {
      await sent;
      setOpen(false);
    } catch (failure) {
      fail('没能按改过的这一步重跑', failure);
    } finally {
      setRerunning(false);
    }
  };
  const rerunAll = async (): Promise<void> => {
    const sent = sender.rerunAll(sessionId);
    if (sent === null) return;
    setError('');
    setLastPatch(null);
    setRerunning(true);
    try {
      await sent;
    } catch (failure) {
      fail('没能整轮重跑', failure);
    } finally {
      setRerunning(false);
    }
  };
  // 三个说法跟审批卡「改一步」那三项同名（plugins/approvals/client/ui/fields.ts）。
  const options = [
    { value: 'path' as const, label: '换个位置' },
    { value: 'param' as const, label: '换个命令' },
    { value: 'files' as const, label: '只动这几个文件' },
  ];
  // 只动这几个文件却一个可勾的都没有：按了也没东西可跑，按钮先不让按。
  const nothingToPick = choice === 'files' && step.paths.length === 0;
  return (
    <div className="step-actions">
      <Popover.Root
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          // 关上再开回到三个选项，不停在上回选的那张表上
          if (!next) setChoice('');
        }}
      >
        <Popover.Trigger asChild>
          <button type="button" className="btn" aria-describedby={titleId}>
            改这一步再跑
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="popover rerun-popover"
            side="bottom"
            align="start"
            sideOffset={8}
            collisionPadding={8}
          >
            {choice === '' ? (
              <div className="rerun-options">
                {options.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className="rerun-option"
                    onClick={() => setChoice(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            ) : (
              <div className="rerun-form">
                {choice === 'path' && (
                  <input
                    className="field-input mono-input"
                    aria-label="新的位置"
                    value={path}
                    onChange={(event) => setPath(event.target.value)}
                  />
                )}
                {choice === 'param' && (
                  <input
                    className="field-input mono-input"
                    aria-label="新的命令"
                    value={param}
                    onChange={(event) => setParam(event.target.value)}
                  />
                )}
                {choice === 'files' &&
                  (step.paths.length > 0 ? (
                    <ul className="rerun-files">
                      {step.paths.map((item) => (
                        <li key={item}>
                          <label>
                            <input
                              type="checkbox"
                              checked={files.includes(item)}
                              onChange={(event) =>
                                setFiles(
                                  event.target.checked
                                    ? [...files, item]
                                    : files.filter((entry) => entry !== item),
                                )
                              }
                            />
                            <span title={item}>{shortPath(item)}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="rerun-note">
                      这一步没碰到文件，没有可勾的。{' '}
                      <button type="button" className="link-btn" onClick={() => setChoice('')}>
                        换个改法
                      </button>
                    </p>
                  ))}
                <div className="rerun-buttons">
                  <button
                    type="button"
                    className="btn btn-primary"
                    aria-disabled={nothingToPick}
                    disabled={rerunning}
                    onClick={() => {
                      if (!nothingToPick) void rerun(patchOf());
                    }}
                  >
                    按这个再跑
                  </button>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => {
                      setChoice('');
                      setOpen(false);
                    }}
                  >
                    不改了
                  </button>
                </div>
              </div>
            )}
            {error !== '' && lastPatch !== null && (
              <p className="rerun-error" role="alert">
                {error}{' '}
                <button
                  type="button"
                  className="link-btn"
                  disabled={rerunning}
                  onClick={() => void rerun(lastPatch)}
                >
                  重试
                </button>
              </p>
            )}
            <Popover.Arrow className="popover-arrow" />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <button
        type="button"
        className="link-btn"
        aria-describedby={titleId}
        disabled={rerunning}
        onClick={() => void rerunAll()}
      >
        整轮重跑
      </button>
      <p className="step-guidance">
        {(known || reason === '') && <strong>{guidance.title}</strong>}
        {(known || reason === '') && <span>{guidance.explanation}</span>}
        {reason !== '' && (
          <code className="step-reason" data-kind="step-reason">
            {reason}
          </code>
        )}
        <ErrorNextSteps
          guidance={guidance}
          handlers={
            composer === undefined
              ? {}
              : { onAskButler: () => composer.askButler(failedStepSummary(step)) }
          }
        />
      </p>
      {error !== '' && lastPatch === null && (
        <p className="rerun-error" role="alert">
          {error}{' '}
          <button
            type="button"
            className="link-btn"
            disabled={rerunning}
            onClick={() => void rerunAll()}
          >
            重试
          </button>
        </p>
      )}
    </div>
  );
}

/** 每一步共用的一份：现在几点、这一轮还在不在回话、停住这一轮的是哪一步。 */
interface StepContext {
  readonly sessionId: string;
  readonly expandEvidence: boolean;
  readonly now: number;
  readonly live: boolean;
  readonly failedId: string;
}

function Step({ step, context }: { step: StepView; context: StepContext }) {
  const { sessionId, expandEvidence, now, live } = context;
  const failed = step.status === 'failed' && step.approval !== 'rejected';
  // 停住这一轮的那一步才自动打开证据、挂重跑那排按钮；中途没成又绕过去的只标「失败」（走查第 4、67 条）。
  const decisive = failed && step.id === context.failedId;
  const evidence = useDisclosure<HTMLDivElement>(decisive || expandEvidence);
  // 这一轮停在了这步上：证据自动打开。只在「刚停住」那一下打开，之后收起由人定。
  const [decisiveBefore, setDecisiveBefore] = useState(decisive);
  if (decisive !== decisiveBefore) {
    setDecisiveBefore(decisive);
    if (decisive) {
      evidence.setOpen(true);
    }
  }
  const [evidenceBefore, setEvidenceBefore] = useState(expandEvidence);
  if (expandEvidence !== evidenceBefore) {
    setEvidenceBefore(expandEvidence);
    if (expandEvidence) {
      evidence.setOpen(true);
    }
  }
  const hasEvidence = step.command !== '' || step.output !== '' || step.paths.length > 0;
  const titleId = useId();
  return (
    <li
      className={'work-step is-' + step.status + (failed ? ' is-failed' : '')}
      data-kind="tool_call"
      data-approval={step.approval}
    >
      <button
        type="button"
        className="step-head"
        aria-expanded={hasEvidence ? evidence.open : undefined}
        disabled={!hasEvidence}
        onClick={evidence.toggle}
      >
        <Icon name={TOOL_ICONS[step.kind] ?? 'terminal'} small />
        <span className="step-verb">{step.verb}</span>
        <span className="step-title" id={titleId}>
          {step.title}
        </span>
        {stepStateText(step) !== '' && <span className="step-state">{stepStateText(step)}</span>}
        {showStepTime(step, now, live) && (
          <span className="step-time">{durationText(stepDuration(step, now, live))}</span>
        )}
      </button>
      {evidence.open && hasEvidence && (
        <div ref={evidence.ref} className="step-evidence" data-kind="evidence">
          {step.command !== '' && <pre className="evidence-block">{step.command}</pre>}
          {step.paths.length > 0 && (
            <p className="evidence-paths">
              {step.paths.map((path, index) => (
                <span key={path}>
                  {index > 0 && '、'}
                  <PathLink path={path} className="evidence-path">
                    {shortPath(path)}
                  </PathLink>
                </span>
              ))}
            </p>
          )}
          {step.output !== '' && <Output value={step.output} />}
        </div>
      )}
      {decisive && <FailedActions step={step} sessionId={sessionId} titleId={titleId} />}
    </li>
  );
}

/** 同一目录连着读的三步以上并成一组，点开仍能逐个看。 */
function ReadGroup({
  row,
  context,
}: {
  row: Extract<StepRow, { kind: 'reads' }>;
  context: StepContext;
}) {
  const open = useDisclosure<HTMLOListElement>(context.expandEvidence);
  const dir = row.dir.replace(/\\/g, '/') + '/';
  return (
    <li className="read-group" data-kind="read-group">
      <button
        type="button"
        className="read-group-head"
        aria-expanded={open.open}
        onClick={open.toggle}
      >
        <Icon name={open.open ? 'chevronDown' : 'chevronRight'} small />
        <span>
          读 · {dir} 下 {row.steps.length} 个文件
        </span>
      </button>
      {open.open && (
        <ol ref={open.ref} className="read-group-items">
          {row.steps.map((step) => (
            <Step key={step.id} step={step} context={context} />
          ))}
        </ol>
      )}
    </li>
  );
}

/** 对话头右侧的全局详略开关：三段按钮，当前那段高亮，只动折叠默认值。 */
export function DetailSwitch() {
  const level = useDetail();
  return (
    <div className="detail-switch-wrap">
      <span className="detail-switch-label" aria-hidden="true">
        步骤
      </span>
      <div className="detail-switch" role="group" aria-label="成员干活的步骤怎么显示">
        {DETAIL_ORDER.map((item) => (
          <button
            key={item}
            type="button"
            className={item === level ? 'detail-option is-active' : 'detail-option'}
            aria-pressed={item === level}
            title={DETAIL_HINTS[item]}
            onClick={() => setDetail(item)}
          >
            {DETAIL_LABELS[item]}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * 成员执行条：折叠时一行（状态点、谁、在干什么、第几步、用时、停止），展开后三层——
 * 计划、每一步、每一步的原始证据（默认收起，没成的那步自动打开）。
 * 「第几步」只在还在做或等批准时出现；做完、停下、没成的结果由摘要那句话说清。
 */
export function ExecutionBar({
  block,
  live,
  memberLabel,
  onStop,
}: {
  block: WorkBlock;
  live: boolean;
  memberLabel: string;
  onStop?: (() => void) | undefined;
}) {
  const view = describeWork(block, live);
  const detailLevel = useDetail();
  const first = block.steps[0];
  // 后端按「群对话~成员」存执行状态，时间线条目只带群对话号。
  const sessionId =
    first === undefined || first.sessionId === ''
      ? ''
      : first.sessionId + (first.memberId === '' ? '' : '~' + first.memberId);
  // 按这条的会话取：别的会话来帧不抹掉这条的标记。
  const determinacy = useDeterminacy(sessionId);
  const running = view.status === 'running' || view.status === 'waiting';
  // 确定性说的是交回来的结果：还在做、等你批的时候没有结果，不出标记
  const level = !running && sessionId !== '' ? determinacy.level : '';
  const summary = summaryWithDeterminacy(view, level, determinacy.summary);
  const mark = level === '' ? '' : DETERMINACY_WORDS[level];
  const detail = useDisclosure<HTMLDivElement>(view.hasFailure);
  // 有一步没成：整条自动展开。只在「刚出现没成」那一下展开，之后收起由人定。
  const [failureBefore, setFailureBefore] = useState(view.hasFailure);
  if (view.hasFailure !== failureBefore) {
    setFailureBefore(view.hasFailure);
    if (view.hasFailure) {
      detail.setOpen(true);
    }
  }
  // 这一轮跑完、做成了：自动收成一行，答案紧跟在下面（走查第 66 条）；「展开」档由人定，不收；
  // 中途没成过的不收，那一步的标记得留在眼前。
  const [statusBefore, setStatusBefore] = useState<WorkStatus>(view.status);
  if (view.status !== statusBefore) {
    setStatusBefore(view.status);
    if (shouldCollapse(statusBefore, view.status, detailLevel, hadFailure(view.steps))) {
      detail.setOpen(false);
    }
  }
  // 详略只改默认折叠值：完整全展开，摘要收起没有失败的那条，标准照旧只自动展开失败。
  const [detailBefore, setDetailBefore] = useState(detailLevel);
  if (detailLevel !== detailBefore) {
    setDetailBefore(detailLevel);
    if (detailLevel === 'full') {
      detail.setOpen(true);
    } else if (detailLevel === 'summary' && !view.hasFailure) {
      detail.setOpen(false);
    } else if (detailLevel === 'standard' && view.hasFailure) {
      detail.setOpen(true);
    }
  }
  const expanded = detail.open;
  const rows = groupSteps(view.steps);
  const now = useNow(running);
  const spent = (running ? now : view.endedAt) - view.startedAt;
  const finished = view.status === 'done';
  const context: StepContext = {
    sessionId,
    expandEvidence: detailLevel === 'full',
    now,
    live,
    failedId: view.failedId,
  };
  const current = Math.min(view.total, view.done + (running ? 1 : 0));
  const segments = view.total > 0 && view.total <= 12 ? view.total : 0;
  return (
    <section
      className={'work is-' + view.status}
      data-kind="work"
      aria-label={memberLabel + '的执行过程'}
    >
      <div className="work-row">
        <button
          type="button"
          className="work-toggle"
          aria-expanded={expanded}
          onClick={detail.toggle}
        >
          <span className="work-dot" aria-hidden="true" />
          <span className="work-text">
            <span className="work-summary">
              <b>{memberLabel}</b>
              {/* 做完收成一行「跑了 N 步 · 用时」：用时紧跟在后面，不另占右边那格。 */}
              {finished ? `${summary} · ${durationText(spent)}` : summary}
            </span>
            {mark !== '' && <span className="work-certainty">{mark}</span>}
          </span>
          {running && view.total > 0 && (
            <span className="work-progress" data-kind="plan-progress">
              {Array.from({ length: segments }, (_, index) => (
                <i key={index} className={index < view.done ? 'is-done' : ''} />
              ))}
              第 {Math.max(1, current)} 步，共 {view.total} 步
            </span>
          )}
          {!finished && (
            <span className="work-time">{running ? elapsed(spent) : durationText(spent)}</span>
          )}
          <Icon name={expanded ? 'chevronDown' : 'chevronRight'} small />
        </button>
        {live && onStop !== undefined && (
          <button
            type="button"
            className="link-btn"
            aria-label={`停止${memberLabel}这一轮`}
            title={`停止${memberLabel}这一轮，已改的文件不会撤回`}
            onClick={onStop}
          >
            停止
          </button>
        )}
      </div>
      {expanded && (
        <div ref={detail.ref} className="work-detail">
          {view.plan.length > 0 && (
            <ol className="work-plan" data-kind="plan" aria-label="计划">
              {view.plan.map((entry, index) => (
                <li key={index} className={'plan-entry is-' + entry.status}>
                  <Icon name={entry.status === 'completed' ? 'check' : 'circle'} small />
                  <span>{entry.content}</span>
                  {planStateText(entry.status, view.status === 'done') !== '' && (
                    <span className="plan-state">
                      {planStateText(entry.status, view.status === 'done')}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )}
          {rows.length > 0 && (
            <ol className="work-steps" aria-label="每一步">
              {rows.map((row, index) =>
                row.kind === 'reads' ? (
                  <ReadGroup key={'reads-' + index} row={row} context={context} />
                ) : (
                  <Step key={row.step.id} step={row.step} context={context} />
                ),
              )}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}

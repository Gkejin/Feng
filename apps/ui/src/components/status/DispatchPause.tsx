/**
 * S29b 全部暂停 / S29b2 禁止改文件：派活后端是唯一真源，状态栏与命令面板共用这一份动作。
 * 不弹二次确认；恢复提示不自动消失，带「关上」。
 */
import type { DispatchStateView } from '@feng/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { messageOf } from '@host';
import {
  dispatchFailureLabel,
  dispatchNoticeTone,
  shownFailure,
  type DispatchFailureOperation,
} from './dispatch-copy';
import { NoticeBar } from './NoticeBar';
import './dispatch-pause.css';

export interface DispatchPauseActions {
  readonly paused: boolean;
  readonly startedAt: number | null;
  readonly runningCount: number;
  readonly queuedCount: number;
  /** 状态栏那句整话：「已暂停 12 分钟」。 */
  readonly durationText: string;
  readonly readOnly: boolean;
  readonly readOnlyPending: boolean;
  readonly readOnlyStoppedMembers: readonly string[];
  readonly pending: boolean;
  readonly pause: () => Promise<void>;
  readonly resume: () => Promise<void>;
  readonly setReadOnly: (value: boolean) => Promise<void>;
}

/** 不满 1 分钟写「已暂停不到 1 分钟」，跟恢复后那句「停了不到 1 分钟」同一个说法，不出「0 分钟」。 */
function statusDurationText(startedAt: number | null, now: number): string {
  const minutes = startedAt === null ? 0 : Math.floor((now - startedAt) / 60_000);
  return minutes < 1 ? '已暂停不到 1 分钟' : `已暂停 ${minutes} 分钟`;
}

export interface DispatchNotice {
  readonly text: string;
  readonly tone?: 'neutral' | 'warning';
  readonly details?: readonly string[];
  readonly retry?: () => void;
}

export function useDispatchPause(): DispatchPauseActions & {
  readonly notice: DispatchNotice | null;
  readonly failure: DispatchNotice | null;
  readonly dismissNotice: () => void;
} {
  const [state, setState] = useState<DispatchStateView | null>(null);
  const [notice, setNotice] = useState<DispatchNotice | null>(null);
  const [failure, setFailure] = useState<DispatchNotice | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [minuteNow, setMinuteNow] = useState(() => Date.now());
  const paused = state?.paused === true;

  useEffect(() => {
    let active = true;
    const offState = window.fengApp.onDispatchState((view) => {
      if (active) setState(view);
    });
    const offNotice = window.fengApp.onDispatchNotice((event) => {
      const tone = dispatchNoticeTone(event.kind);
      if (active && tone !== null) {
        setNotice({
          text: event.message,
          tone,
          ...(event.details === undefined ? {} : { details: event.details }),
        });
      }
    });
    void window.fengApp.dispatchCommand({ op: 'state' }).catch(() => undefined);
    return () => {
      active = false;
      offState();
      offNotice();
    };
  }, []);

  // 规格要求分钟数每分钟走一次；暂停中不每秒重渲染整棵状态树。
  useEffect(() => {
    if (!paused) return undefined;
    setMinuteNow(Date.now());
    const timer = window.setInterval(() => setMinuteNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [paused]);

  const run = useCallback(async (op: DispatchFailureOperation, value?: boolean): Promise<void> => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setFailure(null);
    const retry = () => void run(op, value);
    const label = dispatchFailureLabel(op, value);
    try {
      await window.fengApp.dispatchCommand({
        op,
        ...(value === undefined ? {} : { value }),
      });
    } catch (error: unknown) {
      setFailure({ text: `${label}：${messageOf(error)}`, retry });
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }, []);

  const pause = useCallback(() => run('pause'), [run]);
  const resume = useCallback(() => run('resume'), [run]);
  const setReadOnly = useCallback((value: boolean) => run('setReadOnly', value), [run]);
  return useMemo(
    () => ({
      paused,
      startedAt: state?.pauseStartedAt ?? null,
      runningCount:
        state?.runningSessions.filter((session) => session.status !== 'closed').length ?? 0,
      queuedCount: state?.queuedTasks.length ?? 0,
      readOnly: state?.readOnly === true,
      readOnlyPending: state?.readOnlyPending === true,
      readOnlyStoppedMembers: state?.readOnlyStoppedMembers ?? [],
      pending,
      pause,
      resume,
      setReadOnly,
      notice,
      failure,
      dismissNotice: () => setNotice(null),
      durationText: statusDurationText(state?.pauseStartedAt ?? null, minuteNow),
    }),
    [paused, state, pending, pause, resume, setReadOnly, notice, failure, minuteNow],
  );
}

/** 状态字是文本，不是按钮热区；窄屏收起按钮时它仍留在状态栏外层。 */
export function DispatchPauseState({ actions }: { readonly actions: DispatchPauseActions }) {
  if (!actions.paused) return null;
  return <span className="dispatch-state">{actions.durationText}</span>;
}

export function DispatchReadOnlyState({ actions }: { readonly actions: DispatchPauseActions }) {
  if (!actions.readOnly) return null;
  return (
    <span className="dispatch-state">
      已禁止改文件
      {actions.readOnlyStoppedMembers.length > 0
        ? ` · 已停 ${actions.readOnlyStoppedMembers.length} 个成员`
        : ''}
    </span>
  );
}

export function DispatchPauseButton({
  actions,
  compact = false,
}: {
  readonly actions: DispatchPauseActions;
  readonly compact?: boolean;
}) {
  const button = actions.paused ? (
    <button
      type="button"
      className="dispatch-pause-btn is-resume"
      aria-label="全部继续"
      aria-pressed="true"
      title="全部继续"
      disabled={actions.pending}
      onClick={() => void actions.resume()}
    >
      全部继续
    </button>
  ) : (
    <button
      type="button"
      className="dispatch-pause-btn"
      aria-label="全部暂停"
      aria-pressed="false"
      title="停下所有在干活的成员，排队的不动"
      disabled={actions.pending}
      onClick={() => void actions.pause()}
    >
      全部暂停
    </button>
  );
  if (compact) return button;
  return (
    <span className="dispatch-control">
      <DispatchPauseState actions={actions} />
      {button}
    </span>
  );
}

export function DispatchReadOnlyButton({
  actions,
  compact = false,
}: {
  readonly actions: DispatchPauseActions;
  readonly compact?: boolean;
}) {
  const button = actions.readOnly ? (
    <button
      type="button"
      className="dispatch-pause-btn dispatch-readonly-btn is-exit"
      aria-label={actions.readOnlyPending ? '允许改文件已排队，全部继续后生效' : '允许改文件'}
      aria-pressed="true"
      title={
        actions.readOnlyPending
          ? '已排队，全部继续后生效'
          : actions.readOnlyStoppedMembers.length === 0
            ? '允许改文件'
            : `允许改文件；这几个成员没法禁止，已停：${actions.readOnlyStoppedMembers.join('、')}`
      }
      disabled={actions.pending || actions.readOnlyPending}
      onClick={() => void actions.setReadOnly(false)}
    >
      {actions.readOnlyPending ? '已排队' : '允许改文件'}
    </button>
  ) : (
    <button
      type="button"
      className="dispatch-pause-btn dispatch-readonly-btn"
      aria-label={actions.readOnlyPending ? '禁止改文件已排队，全部继续后生效' : '禁止改文件'}
      aria-pressed="false"
      title={
        actions.readOnlyPending
          ? '已排队，全部继续后生效'
          : actions.readOnlyStoppedMembers.length === 0
            ? '不让成员直接改文件，每次改动都先问你'
            : `不让成员直接改文件，每次改动都先问你；这几个成员没法禁止，已停：${actions.readOnlyStoppedMembers.join('、')}`
      }
      disabled={actions.pending || actions.readOnlyPending}
      onClick={() => void actions.setReadOnly(true)}
    >
      {actions.readOnlyPending ? '已排队' : '禁止改文件'}
    </button>
  );
  if (compact) return button;
  return (
    <span className="dispatch-control">
      <DispatchReadOnlyState actions={actions} />
      {button}
    </span>
  );
}

export function DispatchPauseNotice({
  notice,
  failure,
  stoppedMembers,
  onClose,
}: {
  readonly notice: DispatchNotice | null;
  readonly failure: DispatchNotice | null;
  readonly stoppedMembers: readonly string[];
  readonly onClose: () => void;
}) {
  // 失败提示的「关上」只在这里记：关上的是哪一条，再失败一次是新的一条，照常出。
  const [closedFailure, setClosedFailure] = useState<DispatchNotice | null>(null);
  const shown = shownFailure(failure, closedFailure);
  return (
    <>
      {stoppedMembers.length > 0 ? (
        <NoticeBar
          className="dispatch-readonly-stopped"
          text={`已禁止改文件；这几个成员没法禁止，已停：${stoppedMembers.join('、')}`}
          role="status"
        />
      ) : null}
      {notice !== null ? (
        <NoticeBar
          className="dispatch-pause-notice"
          text={notice.text}
          tone={notice.tone ?? 'neutral'}
          role="status"
          {...(notice.details === undefined ? {} : { details: notice.details })}
          onClose={onClose}
        />
      ) : null}
      {shown !== null ? (
        <NoticeBar
          className="dispatch-pause-error"
          text={shown.text}
          tone="danger"
          role="alert"
          {...(shown.retry === undefined ? {} : { retry: shown.retry })}
          onClose={() => setClosedFailure(shown)}
        />
      ) : null}
    </>
  );
}

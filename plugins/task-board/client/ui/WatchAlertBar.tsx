import { useId, type ReactNode } from 'react';
import {
  tailLines,
  WATCH_ALERT_HINT,
  WATCH_RETRY_HINT,
  watchAlertHeadline,
  type WatchAlert,
  type WatchDecision,
} from './watch-alert';

/** 正在发的处置；没在发为空串。 */
export type WatchPending = WatchDecision | '';

const PENDING_TEXT: Readonly<Record<WatchDecision, string>> = {
  continue: '正在让它继续…',
  retry_request: '正在重问…',
  stop_command: '正在停这条命令…',
  stop_session: '正在停下…',
};

/**
 * 任务详情里的看门狗预警条：一句现象、一句判断、收起的命令和最后几行输出，
 * 再给「继续等」「只重问这一次」「停掉这条命令」和挪进来的「停下」。一屏只有这一个「停下」。
 * 处置都能挽回，不弹确认；发出去前按钮写「正在…」并禁用，没成在条里写原因。
 */
export function WatchAlertBar({
  alert,
  now,
  pending,
  stopping,
  problem,
  done,
  onDecide,
  onStop,
}: {
  readonly alert: WatchAlert;
  readonly now: number;
  readonly pending: WatchPending;
  /** 点过「停下」、还在等它回到排队。 */
  readonly stopping: boolean;
  /** 上一次处置没成的原因；没有为空串。 */
  readonly problem: string;
  /** 上一次处置办成后的一句回音；没有为空串。 */
  readonly done: string;
  readonly onDecide: (decision: WatchDecision) => void;
  readonly onStop: () => void;
}): ReactNode {
  const busy = pending !== '' || stopping;
  const tail = alert.tailOutput === '' ? '' : tailLines(alert.tailOutput);
  const commandName = alert.command === '' ? '这条命令' : `这条命令（${alert.command}）`;
  const retryHintId = useId();
  return (
    <div className="tc-watch" role="status" data-testid="tc-watch-alert">
      <p className="tc-watch-head">{watchAlertHeadline(alert, now)}</p>
      <p className="tc-watch-hint">{WATCH_ALERT_HINT}</p>
      {(alert.command !== '' || tail !== '') && (
        <details className="tc-watch-more">
          <summary>看命令和最后几行输出</summary>
          {alert.command !== '' && <code className="tc-watch-command">{alert.command}</code>}
          {tail !== '' && <pre className="tc-watch-tail">{tail}</pre>}
        </details>
      )}
      <div className="tc-actions">
        <button
          type="button"
          className="tc-action"
          aria-busy={pending === 'continue'}
          disabled={busy}
          onClick={() => onDecide('continue')}
        >
          {pending === 'continue' ? PENDING_TEXT.continue : '继续等'}
        </button>
        <button
          type="button"
          className="tc-action"
          aria-describedby={retryHintId}
          aria-busy={pending === 'retry_request'}
          disabled={busy}
          onClick={() => onDecide('retry_request')}
        >
          {pending === 'retry_request' ? PENDING_TEXT.retry_request : '只重问这一次'}
        </button>
        <button
          type="button"
          className="tc-action"
          aria-label={pending === 'stop_command' ? PENDING_TEXT.stop_command : `停掉${commandName}`}
          aria-busy={pending === 'stop_command'}
          disabled={busy}
          onClick={() => onDecide('stop_command')}
        >
          {pending === 'stop_command' ? PENDING_TEXT.stop_command : '停掉这条命令'}
        </button>
        <button
          type="button"
          className="tc-action"
          aria-busy={stopping}
          disabled={busy}
          onClick={onStop}
        >
          {stopping ? '正在停下…' : '停下'}
        </button>
      </div>
      <p className="tc-watch-retry-hint" id={retryHintId}>
        {WATCH_RETRY_HINT}
      </p>
      {problem !== '' && (
        <p className="tc-note is-warn" role="alert">
          {problem}
        </p>
      )}
      {problem === '' && done !== '' && <p className="tc-note is-ok">{done}</p>}
    </div>
  );
}

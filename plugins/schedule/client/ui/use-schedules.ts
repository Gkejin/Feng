/**
 * 定时任务页的数据和命令：收派活状态里的清单（外壳把定时任务插件的状态并进去）、收定时任务提示，
 * 收插件自己的回执状态认「没办成」；一次只等一条命令，按 command-result 的三条路认成没成。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { SCHEDULE_STATE_EVENT } from '@feng/contracts';
import { messageOf, onDispatchNotice, onDispatchState, useHost } from '@host';
import {
  COMMAND_REPLY_TIMEOUT_MS,
  isScheduleFailureNotice,
  noReplyOutcome,
  outcomeFromError,
  outcomeFromNotice,
  outcomeFromReceipt,
  outcomeFromState,
  resumeNoteOf,
  startCommand,
  type CommandOutcome,
  type PendingCommand,
  type ScheduleCommandOp,
  type SchedulePatch,
} from './command-result';
import { readSchedules, type ScheduleItem } from './schedule-data';

/** 清单多久没来算读不到：和命令通道一样等半分钟。 */
export const LIST_TIMEOUT_MS = 30_000;

/** 写在那一条下面的一句：没办成是 error，「已继续但这次没跑」这类是 info。 */
export interface RowNote {
  readonly id: string;
  readonly text: string;
  readonly tone: 'error' | 'info';
}

export interface SendOptions {
  readonly patch?: SchedulePatch;
  /** 有了结果调它；不给的话没成的那句写在那一条下面。 */
  readonly onDone?: (outcome: CommandOutcome) => void;
}

export interface SchedulesModel {
  readonly schedules: readonly ScheduleItem[];
  readonly loaded: boolean;
  /** 清单读不到的原因；读到了是空串。 */
  readonly loadError: string;
  /** 顶上那条警告：等结果以外收到的定时任务报错。 */
  readonly problem: string;
  readonly clearProblem: () => void;
  /** 正在等结果的那条命令的 key；没有是空串。 */
  readonly busy: string;
  readonly rowNote: RowNote | null;
  readonly clearRowNote: () => void;
  readonly reload: () => void;
  readonly send: (
    op: ScheduleCommandOp,
    id: string,
    payload: Record<string, unknown>,
    failText: string,
    options?: SendOptions,
  ) => void;
}

export function useSchedules(): SchedulesModel {
  const host = useHost();
  const [schedules, setSchedules] = useState<readonly ScheduleItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState('');
  const [rowNote, setRowNote] = useState<RowNote | null>(null);
  const latest = useRef<readonly ScheduleItem[]>([]);
  const pending = useRef<{
    readonly command: PendingCommand;
    readonly onDone: ((outcome: CommandOutcome) => void) | undefined;
    note: string;
  } | null>(null);
  const pendingTimer = useRef<number | null>(null);
  const listTimer = useRef<number | null>(null);
  const loadedRef = useRef(false);

  const settle = useCallback((command: PendingCommand, outcome: CommandOutcome) => {
    const current = pending.current;
    if (current?.command !== command) return;
    pending.current = null;
    if (pendingTimer.current !== null) {
      window.clearTimeout(pendingTimer.current);
      pendingTimer.current = null;
    }
    setBusy('');
    if (current.onDone !== undefined) {
      current.onDone(outcome);
    } else if (!outcome.ok) {
      setRowNote({ id: command.id, text: outcome.text, tone: 'error' });
    }
    // 「继续」办成了、这次却没跑：照插件的提示写在那一条下面，不当成没成。
    if (outcome.ok && current.note !== '') {
      setRowNote({ id: command.id, text: current.note, tone: 'info' });
    }
  }, []);

  const reload = useCallback(() => {
    setLoadError('');
    if (listTimer.current !== null) window.clearTimeout(listTimer.current);
    listTimer.current = window.setTimeout(() => {
      listTimer.current = null;
      if (!loadedRef.current) {
        setLoadError('半分钟没等到定时任务的清单，可能定时任务插件还没起来');
      }
    }, LIST_TIMEOUT_MS);
    void host.dispatch.command('schedule-list', {}).catch((error: unknown) => {
      if (listTimer.current !== null) window.clearTimeout(listTimer.current);
      listTimer.current = null;
      if (!loadedRef.current) setLoadError(`没能读到定时任务：${messageOf(error)}`);
      else setProblem(`没能刷新定时任务：${messageOf(error)}`);
    });
  }, [host]);

  useEffect(() => {
    let active = true;
    const offState = onDispatchState((view) => {
      if (!active) return;
      const next = readSchedules(view.schedules);
      latest.current = next;
      loadedRef.current = true;
      setSchedules(next);
      setLoaded(true);
      setLoadError('');
      const current = pending.current;
      if (current === null) return;
      const outcome = outcomeFromState(current.command, next);
      if (outcome !== null) settle(current.command, outcome);
    });
    // 插件自己的回执：没办成时带 ok:false 和原因（外壳并进派活状态时不带这两项，要在这条路上收）。
    const offReceipt = host.events.on(SCHEDULE_STATE_EVENT, (event) => {
      if (!active) return;
      const current = pending.current;
      const state = event['state'];
      if (current === null || typeof state !== 'object' || state === null) return;
      const outcome = outcomeFromReceipt(current.command, state);
      if (outcome !== null) settle(current.command, outcome);
    });
    const offNotice = onDispatchNotice((event) => {
      if (!active) return;
      const current = pending.current;
      if (current !== null) {
        const note = resumeNoteOf(current.command, event);
        if (note !== '') {
          current.note = note;
          return;
        }
        const outcome = outcomeFromNotice(current.command, event);
        if (outcome !== null) {
          settle(current.command, outcome);
          return;
        }
      }
      if (isScheduleFailureNotice(event.kind)) setProblem(event.message);
    });
    reload();
    return () => {
      active = false;
      offState();
      offReceipt();
      offNotice();
      pending.current = null;
      if (pendingTimer.current !== null) window.clearTimeout(pendingTimer.current);
      pendingTimer.current = null;
      if (listTimer.current !== null) window.clearTimeout(listTimer.current);
      listTimer.current = null;
    };
  }, [host, reload, settle]);

  /** 发命令：送到了不算成，等插件推来的清单、回执或提示认出结果；没送到当场算没成。 */
  const send = useCallback(
    (
      op: ScheduleCommandOp,
      id: string,
      payload: Record<string, unknown>,
      failText: string,
      options: SendOptions = {},
    ) => {
      const command = startCommand(op, id, latest.current, failText, options.patch);
      pending.current = { command, onDone: options.onDone, note: '' };
      setBusy(command.key);
      setRowNote(null);
      if (pendingTimer.current !== null) window.clearTimeout(pendingTimer.current);
      pendingTimer.current = window.setTimeout(
        () => settle(command, noReplyOutcome(command)),
        COMMAND_REPLY_TIMEOUT_MS,
      );
      void host.dispatch.command(op, payload).catch((error: unknown) => {
        settle(command, outcomeFromError(command, messageOf(error)));
      });
    },
    [host, settle],
  );

  return {
    schedules,
    loaded,
    loadError,
    problem,
    clearProblem: useCallback(() => setProblem(''), []),
    busy,
    rowNote,
    clearRowNote: useCallback(() => setRowNote(null), []),
    reload,
    send,
  };
}

/**
 * 定时任务的历次结果怎么说：每次是怎么跑起来的、成没成、什么时候，以及「上次」那一下给列表的状态点用。
 * 时刻写法走宿主的 whenText（今天 09:05、昨天 23:59、3 月 1 日 08:00），全软件一个样。
 */
import type { ScheduleRunStatus, ScheduleRunTrigger } from '@feng/contracts';
import { whenText } from '@host';
import type { RunItem, ScheduleItem } from './schedule-data';

/** 这次是怎么跑起来的。 */
export const RUN_TRIGGER_LABELS: Readonly<Record<ScheduleRunTrigger, string>> = {
  scheduled: '到点跑的',
  'catch-up': '开机或醒来补跑的',
  manual: '点「立即跑一次」跑的',
  resume: '点「继续」时跑的',
};

/** 这次成没成。 */
export const RUN_STATUS_LABELS: Readonly<Record<ScheduleRunStatus, string>> = {
  running: '正在跑',
  done: '做完了',
  failed: '没做成',
};

export const NEVER_RAN_TEXT = '还没跑过';

/** 一次的时刻：开始时刻，读不出来用计划时刻；都读不出来回空串。 */
export function runWhen(run: RunItem, now: number): string {
  const at = Number.isNaN(run.startedAt) ? run.plannedAt : run.startedAt;
  return Number.isNaN(at) ? '' : whenText(at, now);
}

/** 历次结果里一次的一句话：「今天 09:00 · 到点跑的 · 做完了」；没做成带上原因。 */
export function runSummary(run: RunItem, now: number): string {
  const when = runWhen(run, now);
  const status =
    run.status === 'failed' && run.error !== ''
      ? `${RUN_STATUS_LABELS.failed}：${run.error}`
      : RUN_STATUS_LABELS[run.status];
  return [when, RUN_TRIGGER_LABELS[run.trigger], status].filter((part) => part !== '').join(' · ');
}

/** 点开这一次看到的正文：交回的正文；还在跑、没交回、没做成各说一句。 */
export function runBody(run: RunItem): string {
  if (run.result !== '') return run.result;
  if (run.status === 'running') return '还在跑，成员交回后这里显示结果。';
  if (run.status === 'failed') {
    return run.error === '' ? '这次没做成，成员没说原因。' : `这次没做成：${run.error}`;
  }
  return '成员这次没写正文。';
}

/** 列表上状态点的几种：没跑过、在跑、上次做完、上次没做成、跑过但结果没记下（老条目只有 lastRun）。 */
export type LastRunKind = 'never' | 'running' | 'done' | 'failed' | 'ran';

export interface LastRunState {
  readonly kind: LastRunKind;
  /** 悬停和读屏念的整句，比如「上次 今天 09:00 做完了」。 */
  readonly label: string;
}

/** 状态点取哪种、念什么：有运行记录看最新那次，没有就看老记账 lastRun。 */
export function lastRunState(item: ScheduleItem, now: number): LastRunState {
  const latest = item.runs[0];
  if (latest !== undefined) {
    const when = runWhen(latest, now);
    if (latest.status === 'running') {
      return {
        kind: 'running',
        label: `正在跑（${RUN_TRIGGER_LABELS[latest.trigger]}${when === '' ? '' : `，${when} 开始`}）`,
      };
    }
    const head = when === '' ? '上次' : `上次 ${when}`;
    if (latest.status === 'failed') {
      return {
        kind: 'failed',
        label: `${head} 没做成${latest.error === '' ? '' : `：${latest.error}`}`,
      };
    }
    return { kind: 'done', label: `${head} 做完了` };
  }
  if (!Number.isNaN(item.lastRun)) {
    return { kind: 'ran', label: `上次 ${whenText(item.lastRun, now)} 跑过` };
  }
  return { kind: 'never', label: NEVER_RAN_TEXT };
}

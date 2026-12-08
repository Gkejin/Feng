/**
 * 定时任务列表里「上次跑」那段：建了定时任务，不用翻任务中心也看得出到点跑没跑过、上回是什么时候。
 * 时刻取条目的 lastRun（派出去并记账的那次计划时刻），写法跟旁边「下一次」同一套：今天、昨天直接说，更早写日期和星期。
 */
import { nextRunLabel } from './cron-text';

function startOfDay(at: number): number {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 没跑过（或记下的时刻读不出来）写「还没跑过」；跑过写「上次跑 今天 08:00」。 */
export function lastRunText(lastRun: string | null, now: number): string {
  const at = lastRun === null ? Number.NaN : Date.parse(lastRun);
  if (Number.isNaN(at)) return '还没跑过';
  const days = Math.round((startOfDay(at) - startOfDay(now)) / 86_400_000);
  if (days === -1) {
    const when = new Date(at);
    return `上次跑 昨天 ${pad(when.getHours())}:${pad(when.getMinutes())}`;
  }
  return `上次跑 ${nextRunLabel(at, now)}`;
}

import { useEffect, useState } from 'react';
import type { ScheduleView } from '@feng/contracts';
import { useRuntime } from '../../host/react';
import { nextRunLabel } from '../../host';
import './side-panel.css';

export interface NextSchedule {
  /** 没暂停的条数。 */
  readonly active: number;
  readonly text: string;
  readonly at: number;
}

/** 没暂停、算得出下一次的条目里最先到点的那条；一条都没有返回 null。 */
export function nextSchedule(schedules: readonly ScheduleView[]): NextSchedule | null {
  const running = schedules.filter((entry) => !entry.paused);
  let best: { text: string; at: number } | null = null;
  for (const entry of running) {
    const at = entry.nextRun === null ? Number.NaN : Date.parse(entry.nextRun);
    if (Number.isNaN(at)) continue;
    if (best === null || at < best.at) best = { text: entry.text, at };
  }
  return best === null ? null : { active: running.length, ...best };
}

/** 到点后一分钟内调度器多半正在发，不算错过。 */
const MISSED_GRACE_MS = 60_000;

/**
 * 「下次定时」那行字：时刻已经过去（错过了点、调度器还没把下一次往后推）时，
 * 在时刻后面写明「错过了，等补跑」，不把过去的时刻当成接下来要发生的事。
 */
export function scheduleLineText(next: NextSchedule, now: number): string {
  const missed = next.at + MISSED_GRACE_MS < now ? '（错过了，等补跑）' : '';
  return `下次定时：${nextRunLabel(next.at, now)}${missed} ${next.text}`;
}

/** 定时任务都暂停了时留的那一行字。 */
export const ALL_PAUSED_TEXT = '定时任务都暂停了';

export interface ScheduleLineView {
  readonly text: string;
  /** 悬停提示。 */
  readonly title: string;
  /** 没暂停的条数：多于一条时行尾写「共 N 个」。 */
  readonly active: number;
}

/**
 * 右栏那一行写什么：有算得出下一次的，写最先到点的那条；有条目但全暂停了，写「定时任务都暂停了」，
 * 不整行消失，点开照旧管理；一条都没有、或没暂停的都算不出下一次，不占位置（null）。
 */
export function scheduleLine(
  schedules: readonly ScheduleView[],
  now: number,
): ScheduleLineView | null {
  const next = nextSchedule(schedules);
  if (next !== null) {
    return {
      text: scheduleLineText(next, now),
      title: `${next.text}（点开管理定时任务）`,
      active: next.active,
    };
  }
  if (schedules.length > 0 && schedules.every((entry) => entry.paused)) {
    return { text: ALL_PAUSED_TEXT, title: `${ALL_PAUSED_TEXT}（点开管理定时任务）`, active: 0 };
  }
  return null;
}

/**
 * 「下次定时」那一行：定时任务下一次什么时候跑、跑什么；点开定时任务中心。
 * 眼下没挂到任何地方：定时任务不属于哪段对话，已从对话右栏拿掉（走查第 83、93 条），等定时任务有自己的页面再用。
 * 一条定时任务都没有就不占位置；全暂停了留一行「定时任务都暂停了」当入口，免得找不到在哪接着开。
 * 规格见记忆仓库 项目/风/调研/界面参考/右侧面板/右侧面板.md「定下的做法」。
 */
export function SchedulesLine() {
  const runtime = useRuntime();
  const [schedules, setSchedules] = useState<readonly ScheduleView[]>([]);
  // 「明天 09:00」这类说法跟着时间走，一分钟重算一次
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const off = window.fengApp.onDispatchState((view) => setSchedules(view.schedules ?? []));
    void window.fengApp.dispatchCommand({ op: 'schedule-list' }).catch(() => undefined);
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      off();
      window.clearInterval(timer);
    };
  }, []);

  const line = scheduleLine(schedules, now);
  if (line === null) return null;
  return (
    <div className="side-tail" data-kind="side-schedules">
      <button
        type="button"
        className="side-change"
        title={line.title}
        aria-label={`${line.text}，点开管理定时任务`}
        onClick={() => runtime.runCommand('schedule.open')}
      >
        <span className="side-change-label">{line.text}</span>
        {line.active > 1 && <span className="side-output-task">共 {line.active} 个</span>}
      </button>
    </div>
  );
}

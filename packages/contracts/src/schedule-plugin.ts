/**
 * 定时任务插件的消息：外壳转给它的命令、它发的状态与通知。
 * 状态里的条目形状和派活契约里的 ScheduleView 一致，界面照旧从派活状态里读（外壳把这里并进去）。
 */
import type { ScheduleView } from './m9.js';

export const SCHEDULE_COMMAND_EVENT = 'schedule/command';
export const SCHEDULE_STATE_EVENT = 'schedule/state';
export const SCHEDULE_NOTICE_EVENT = 'schedule/notice';

/**
 * 定时任务通知的全部种类，只在这一处列；壳按种类表放行，表外的在壳里就被丢掉、界面收不到。
 * 插件里新加一种通知要同时加进来，tests/unit/schedule-notice-kinds.test.ts 会扫插件源码对账。
 */
export const SCHEDULE_NOTICE_KINDS = [
  'schedule_error',
  'schedule_storage',
  'schedule_running',
  'schedule_skipped',
] as const;

export type ScheduleNoticeKind = (typeof SCHEDULE_NOTICE_KINDS)[number];

export interface ScheduleStateView {
  /** 定时派活的全部条目，和 scheduleTable.list() 一一对应。 */
  readonly schedules: readonly ScheduleView[];
  /**
   * 命令回执里命令没办成时才有：ok 为 false，error 是一句中文原因（比如「立即跑一次」没跑成为什么）。
   * 办成了和主动播报的状态都不带这两项。界面靠它就地说原因，壳解析时不能丢。
   */
  readonly ok?: false;
  readonly error?: string;
}

export interface ScheduleStateEvent {
  readonly type: typeof SCHEDULE_STATE_EVENT;
  readonly pluginId: string;
  readonly state: ScheduleStateView;
}

export interface ScheduleNoticeEvent {
  readonly type: typeof SCHEDULE_NOTICE_EVENT;
  readonly pluginId: string;
  readonly kind: ScheduleNoticeKind;
  readonly message: string;
  readonly at: number;
}

/** 状态事件和通知事件共用的解析；认不出或形状不对都回 null，壳不转给界面。 */
export function parseScheduleEvent(
  value: unknown,
): ScheduleStateEvent | ScheduleNoticeEvent | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const pluginId = record['pluginId'];
  if (typeof pluginId !== 'string' || pluginId === '') {
    return null;
  }
  if (record['type'] === SCHEDULE_STATE_EVENT) {
    const state = record['state'];
    if (typeof state !== 'object' || state === null || Array.isArray(state)) {
      return null;
    }
    const schedules = (state as Record<string, unknown>)['schedules'];
    if (!Array.isArray(schedules)) {
      return null;
    }
    // 命令没办成的回执：带上 ok:false 和原因；原因不是字符串时只留 ok:false，界面写通用的话。
    const failed = (state as Record<string, unknown>)['ok'] === false;
    const error = (state as Record<string, unknown>)['error'];
    return {
      type: SCHEDULE_STATE_EVENT,
      pluginId,
      state: {
        schedules: schedules as readonly ScheduleView[],
        ...(failed ? { ok: false as const } : {}),
        ...(failed && typeof error === 'string' ? { error } : {}),
      },
    };
  }
  if (record['type'] === SCHEDULE_NOTICE_EVENT) {
    const kind = record['kind'];
    const message = record['message'];
    const at = record['at'];
    const kinds: readonly string[] = SCHEDULE_NOTICE_KINDS;
    if (typeof kind !== 'string' || !kinds.includes(kind)) {
      return null;
    }
    if (typeof message !== 'string' || typeof at !== 'number') {
      return null;
    }
    return {
      type: SCHEDULE_NOTICE_EVENT,
      pluginId,
      kind: kind as ScheduleNoticeKind,
      message,
      at,
    };
  }
  return null;
}

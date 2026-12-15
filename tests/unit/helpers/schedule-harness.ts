/**
 * 定时任务插件后端的单测装置：假的派活服务、调度存档（含运行记录）、定时器和事件总线。
 * 现在的时刻由用例用 vi.setSystemTime 固定；节拍定时器只记下回调，用例手动 tick。
 */
import type {
  ScheduleRecord,
  ScheduleRunRecord,
  SchedulesStore,
} from '../../../packages/contracts/src/index';

const scheduleUrl = new URL('../../../plugins/schedule/server/index.mjs', import.meta.url).href;
const { default: applySchedule } = (await import(scheduleUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

export const COMMAND_EVENT = 'schedule/command';
export const STATE_EVENT = 'schedule/state';
export const NOTICE_EVENT = 'schedule/notice';
export const BOARD_STATE_EVENT = 'task-board/state';
export const ATTENTION_EVENT = 'member/attention';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

export interface ScheduleViewLike {
  id: string;
  name: string | null;
  cron: string;
  timezone: string;
  text: string;
  memberId: string;
  catchUp: string;
  paused: boolean;
  lastRun: string | null;
  anchorAt: string | null;
  createdAt: string;
  nextRun: string | null;
  runs?: ScheduleRunRecord[];
}

export interface ScheduleHarness {
  events: { event: string; payload: Record<string, unknown> }[];
  dispatched: Record<string, unknown>[];
  rows: Map<string, ScheduleRecord>;
  runs: Map<string, ScheduleRunRecord>;
  removedRunIds: string[];
  /** 派活服务下一次回什么：ok、成员忙、额度不够。 */
  dispatchReply: { value: { ok: boolean; reason?: string } };
  dispatchPaused: { value: boolean };
  command(op: string, payload?: Record<string, unknown>): Promise<Record<string, unknown>>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  /** 任务清单回一帧：这几件在清单里，状态照给的写。 */
  board(tasks: { id: string; status?: string }[]): Promise<void>;
  tick(): Promise<void>;
  latest(): ScheduleViewLike[];
  notices(): Record<string, unknown>[];
}

export function baseRecord(id: string, overrides: Partial<ScheduleRecord> = {}): ScheduleRecord {
  return {
    id,
    name: null,
    cron: '0 9 * * *',
    timezone: 'UTC',
    text: '只回一句定时任务跑了',
    memberId: 'feng',
    sessionMode: 'new',
    sessionId: null,
    resultSessionId: null,
    worktree: null,
    catchUp: 'skip',
    paused: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    lastRun: null,
    resumedAt: null,
    anchorAt: null,
    ...overrides,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function settle(): Promise<void> {
  // 插件里的事件回调是 void 出去的 Promise：等一个宏任务让状态事件落地（用例只假 Date）。
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

export async function makeScheduleHarness(
  options: {
    seed?: readonly ScheduleRecord[];
    seedRuns?: readonly ScheduleRunRecord[];
    withRuns?: boolean;
  } = {},
): Promise<ScheduleHarness> {
  const rows = new Map<string, ScheduleRecord>(
    (options.seed ?? []).map((record) => [record.id, { ...record }] as const),
  );
  const runs = new Map<string, ScheduleRunRecord>(
    (options.seedRuns ?? []).map((run) => [run.id, { ...run }] as const),
  );
  const removedRunIds: string[] = [];
  const put = (record: ScheduleRecord): void => {
    rows.set(record.id, { ...record });
  };
  const store: SchedulesStore = {
    list: () => [...rows.values()].map((record) => ({ ...record })),
    put,
    upsert: put,
    remove: (id) => {
      for (const [runId, run] of [...runs]) if (run.scheduleId === id) runs.delete(runId);
      return rows.delete(id);
    },
    ...(options.withRuns === false
      ? {}
      : {
          listRuns: () => [...runs.values()].map((run) => ({ ...run })),
          putRun: (run: ScheduleRunRecord) => {
            runs.set(run.id, { ...run });
          },
          removeRuns: (_scheduleId: string, runIds: readonly string[]) => {
            for (const runId of runIds) {
              removedRunIds.push(runId);
              runs.delete(runId);
            }
          },
        }),
  };
  const listeners = new Map<string, Listener[]>();
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const dispatched: Record<string, unknown>[] = [];
  const dispatchReply = { value: { ok: true } as { ok: boolean; reason?: string } };
  const dispatchPaused = { value: false };
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>) {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), handler]);
      return () => {
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((item) => item !== handler),
        );
      };
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    'dispatch:schedules-store': store,
    'dispatch:service': {
      paused: () => dispatchPaused.value,
      dispatchScheduled: (payload: Record<string, unknown>) => {
        if (dispatchReply.value.ok) dispatched.push(payload);
        return Promise.resolve(dispatchReply.value);
      },
    },
  };
  let tickCallback: () => void = () => undefined;
  const timer = {
    setTimeout: (callback: () => void) => {
      tickCallback = callback;
      return { dispose: () => undefined };
    },
  };
  await applySchedule(ctx, { dataDir: '/data/schedule', pluginDir: '/plugins/schedule', timer });

  function lastStateFor(requestId: string): Record<string, unknown> {
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const item = events[index];
      if (item?.event === STATE_EVENT && item.payload['requestId'] === requestId) {
        const state = item.payload['state'];
        return isRecord(state) ? state : {};
      }
    }
    return {};
  }

  let requestCounter = 0;
  return {
    events,
    dispatched,
    rows,
    runs,
    removedRunIds,
    dispatchReply,
    dispatchPaused,
    async command(op, payload = {}) {
      requestCounter += 1;
      const requestId = `req-${requestCounter}`;
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op, requestId, ...payload });
      }
      await settle();
      return lastStateFor(requestId);
    },
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
      await settle();
    },
    async board(tasks) {
      for (const handler of [...(listeners.get(BOARD_STATE_EVENT) ?? [])]) {
        await handler({ pluginId: 'task-board', state: { tasks } });
      }
      await settle();
    },
    async tick() {
      tickCallback();
      await settle();
    },
    latest() {
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const item = events[index];
        if (item?.event !== STATE_EVENT) continue;
        const state = item.payload['state'];
        if (isRecord(state) && Array.isArray(state['schedules'])) {
          return state['schedules'] as ScheduleViewLike[];
        }
      }
      return [];
    },
    notices() {
      return events.filter((item) => item.event === NOTICE_EVENT).map((item) => item.payload);
    },
  };
}

// 走查 80：定时任务的历次结果——新的在前、触发方式和成没成的说法、没跑过怎么说、点开看什么。
import { describe, expect, it } from 'vitest';
import {
  SCHEDULE_RUN_STATUSES,
  SCHEDULE_RUN_TRIGGERS,
  parseScheduleEvent,
} from '../../packages/contracts/src/index';
import {
  NEVER_RAN_TEXT,
  RUN_STATUS_LABELS,
  RUN_TRIGGER_LABELS,
  lastRunState,
  runBody,
  runSummary,
} from '../../plugins/schedule/client/ui/run-history';
import { readRun, readSchedules, sortRuns } from '../../plugins/schedule/client/ui/schedule-data';

const NOW = new Date(2026, 11, 16, 12, 0).getTime();

function at(day: number, hour: number, minute = 0): string {
  return new Date(2026, 11, day, hour, minute).toISOString();
}

function rawRun(id: string, startedAt: string, more: Record<string, unknown> = {}) {
  return {
    id,
    scheduleId: 's1',
    taskId: id,
    sessionId: `sched-s1-${id}`,
    trigger: 'scheduled',
    plannedAt: startedAt,
    startedAt,
    status: 'done',
    finishedAt: startedAt,
    result: '定时任务跑了',
    error: null,
    ...more,
  };
}

function runOf(raw: Record<string, unknown>) {
  const run = readRun(raw);
  if (run === null) throw new Error('读不出这一次');
  return run;
}

describe('历次记录排序', () => {
  it('新的在前：不管后端给的什么顺序', () => {
    const [item] = readSchedules([
      {
        id: 's1',
        runs: [rawRun('a', at(14, 9)), rawRun('c', at(16, 9)), rawRun('b', at(15, 9))],
      },
    ]);
    expect(item?.runs.map((run) => run.id)).toEqual(['c', 'b', 'a']);
  });

  it('开始时刻读不出来按计划时刻排，都读不出来排最后；同一时刻按编号排得稳', () => {
    const runs = [
      runOf(rawRun('x', 'garbage', { plannedAt: 'garbage' })),
      runOf(rawRun('p', '', { plannedAt: at(16, 8) })),
      runOf(rawRun('m1', at(15, 9))),
      runOf(rawRun('m2', at(15, 9))),
    ];
    expect(sortRuns(runs).map((run) => run.id)).toEqual(['p', 'm2', 'm1', 'x']);
  });
});

describe('触发方式和状态的说法', () => {
  it('契约里每种触发方式、每种状态都有说法', () => {
    for (const trigger of SCHEDULE_RUN_TRIGGERS) expect(RUN_TRIGGER_LABELS[trigger]).not.toBe('');
    for (const status of SCHEDULE_RUN_STATUSES) expect(RUN_STATUS_LABELS[status]).not.toBe('');
  });

  it('一次一句：什么时候 · 怎么跑起来的 · 成没成；没做成带原因', () => {
    expect(runSummary(runOf(rawRun('a', at(16, 9))), NOW)).toBe('今天 09:00 · 到点跑的 · 做完了');
    expect(
      runSummary(runOf(rawRun('b', at(15, 22, 11), { trigger: 'manual', status: 'running' })), NOW),
    ).toBe('昨天 22:11 · 点「立即跑一次」跑的 · 正在跑');
    expect(
      runSummary(
        runOf(
          rawRun('c', at(3, 7), {
            trigger: 'catch-up',
            status: 'failed',
            error: '成员说没做完',
          }),
        ),
        NOW,
      ),
    ).toBe('12 月 3 日 07:00 · 开机或醒来补跑的 · 没做成：成员说没做完');
  });

  it('不认得的触发方式、状态整次丢掉，不瞎说', () => {
    expect(readRun(rawRun('a', at(16, 9), { trigger: 'whenever' }))).toBeNull();
    expect(readRun(rawRun('a', at(16, 9), { status: 'maybe' }))).toBeNull();
    expect(readRun(null)).toBeNull();
  });

  it('点开看到的：交回的正文；还在跑、没交回、没做成各说一句', () => {
    expect(runBody(runOf(rawRun('a', at(16, 9))))).toBe('定时任务跑了');
    expect(runBody(runOf(rawRun('b', at(16, 9), { status: 'running', result: null })))).toContain(
      '还在跑',
    );
    expect(runBody(runOf(rawRun('c', at(16, 9), { result: '  ' })))).toBe('成员这次没写正文。');
    expect(
      runBody(runOf(rawRun('d', at(16, 9), { status: 'failed', result: null, error: '额度不够' }))),
    ).toBe('这次没做成：额度不够');
  });
});

describe('没跑过', () => {
  it('没有运行记录也没有老记账：状态说「还没跑过」', () => {
    const [item] = readSchedules([{ id: 's1', lastRun: null }]);
    if (item === undefined) throw new Error('读不出这一条');
    expect(item.runs).toEqual([]);
    expect(lastRunState(item, NOW)).toEqual({ kind: 'never', label: NEVER_RAN_TEXT });
  });

  it('老版本插件不带 runs：按空列表收，不报错', () => {
    const [item] = readSchedules([{ id: 's1', runs: 'oops' }]);
    expect(item?.runs).toEqual([]);
  });
});

describe('命令回执', () => {
  it('壳解析插件状态时留着「没办成」的 ok:false 和原因，办成的回执不带', () => {
    const failed = parseScheduleEvent({
      type: 'schedule/state',
      pluginId: 'schedule',
      state: { schedules: [], ok: false, error: '派活整体暂停着，这次没跑' },
    });
    expect(failed?.type === 'schedule/state' ? failed.state : null).toEqual({
      schedules: [],
      ok: false,
      error: '派活整体暂停着，这次没跑',
    });
    const fine = parseScheduleEvent({
      type: 'schedule/state',
      pluginId: 'schedule',
      state: { schedules: [] },
    });
    expect(fine?.type === 'schedule/state' ? fine.state : null).toEqual({ schedules: [] });
  });
});

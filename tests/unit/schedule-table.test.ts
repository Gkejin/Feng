import { describe, expect, it } from 'vitest';

import { createScheduleTable } from '../../plugins/schedule/schedules.mjs';

const timezone = 'Asia/Shanghai';
const t0 = new Date('2026-11-19T00:00:00.000Z');
const t1 = new Date('2026-11-19T00:01:00.000Z');
const t2 = new Date('2026-11-19T00:02:00.000Z');
const t3 = new Date('2026-11-19T00:03:00.000Z');
const t4 = new Date('2026-11-19T00:04:00.000Z');

function minuteTask(overrides: Record<string, unknown> = {}) {
  return {
    cron: '*/1 * * * *',
    timezone,
    text: '检查队列',
    memberId: 'member-1',
    sessionMode: 'new' as const,
    catchUp: 'skip' as const,
    ...overrides,
  };
}

describe('schedule 插件调度表 createScheduleTable', () => {
  it('每分钟任务到点进入 due，markRun 后同一时刻不再出现', () => {
    const table = createScheduleTable({ now: t0 });
    const added = table.add(minuteTask(), t0);

    expect(added.id).toBe('schedule-1');
    expect(added.paused).toBe(false);
    expect(added.lastRun).toBe(null);
    expect(added.createdAt).toBe(t0.toISOString());
    expect(added.nextRun).toBe(t1.toISOString());
    expect(table.due(t0)).toEqual([]);
    expect(table.due(t1).map((entry) => entry.id)).toEqual([added.id]);

    table.markRun(added.id, t1);
    expect(table.due(t1)).toEqual([]);
    expect(table.due(t2).map((entry) => entry.id)).toEqual([added.id]);
    expect(table.list()[0]?.nextRun).toBe(t2.toISOString());
  });

  it('暂停一天后带 at 恢复，不会立刻到点，下一次从 resumedAt 往后推', () => {
    const table = createScheduleTable({ now: t0 });
    const added = table.add(minuteTask(), t0);
    const day = new Date('2026-11-20T00:00:00.000Z');
    const dayPlusOneMinute = new Date('2026-11-20T00:01:00.000Z');

    table.pause(added.id);
    expect(table.list()[0]?.paused).toBe(true);
    expect(table.list()[0]?.nextRun).toBe(null);
    expect(table.due(day)).toEqual([]);

    const resumed = table.resume(added.id, day);
    expect(resumed.paused).toBe(false);
    expect(resumed.resumedAt).toBe(day.toISOString());
    expect(resumed.nextRun).toBe(dayPlusOneMinute.toISOString());
    expect(table.due(day)).toEqual([]);
    expect(table.due(dayPlusOneMinute).map((entry) => entry.id)).toEqual([added.id]);
  });

  it("sessionMode 为 'resume' 时缺 sessionId 会被拒", () => {
    const table = createScheduleTable({ now: t0 });
    expect(() => table.add(minuteTask({ sessionMode: 'resume' }), t0)).toThrowError(/sessionId/);
    const added = table.add(minuteTask({ sessionMode: 'resume', sessionId: 'session-9' }), t0);
    expect(added.sessionId).toBe('session-9');
  });

  it('cron 写错时透传 nextRuns 的中文错误', () => {
    const table = createScheduleTable({ now: t0 });
    expect(() => table.add(minuteTask({ cron: '0 9 *' }), t0)).toThrowError(/cron 表达式.*不合法/);
    expect(() => table.add(minuteTask({ cron: '60 9 * * *' }), t0)).toThrowError(/分字段不合法/);
  });

  it('remove 后 list 与 due 都不再包含该条目', () => {
    const table = createScheduleTable({ now: t0 });
    const added = table.add(minuteTask(), t0);
    expect(table.remove(added.id)).toBe(true);
    expect(table.list()).toEqual([]);
    expect(table.due(t1)).toEqual([]);
  });

  it("missedOnStartup：'latest' 关机错过 3 次只补 1 次，'skip' 不补，补完 due 为空", () => {
    const table = createScheduleTable({ now: t0 });
    const latest = table.add(minuteTask({ id: 'latest', catchUp: 'latest' }), t0);
    const skip = table.add(minuteTask({ id: 'skip', catchUp: 'skip' }), t0);

    const records = table.missedOnStartup(t4);

    expect(records).toHaveLength(1);
    expect(records[0]?.entry.id).toBe(latest.id);
    expect(records[0]?.missedAt).toBe(t3.toISOString());
    for (const id of [skip.id, latest.id]) {
      const entry = table.list().find((item) => item.id === id);
      expect(entry?.lastRun).toBe(null);
      expect(entry?.anchorAt).toBe(t4.toISOString());
    }
    expect(table.due(t4)).toEqual([]);
  });

  it('skip 只错过一次且节拍没试派过：due 为空，锚点挪到 now', () => {
    const table = createScheduleTable({ now: t0 });
    const lastRun = new Date('2026-11-17T18:00:00.000Z');
    const added = table.add(
      minuteTask({ id: 'slept-skip', cron: '0 18 * * *', timezone: 'UTC', catchUp: 'skip' }),
      lastRun,
    );
    table.markRun(added.id, lastRun);
    const now = new Date('2026-11-19T12:00:00.000Z');

    expect(table.due(now)).toEqual([]);
    const entry = table.list()[0];
    expect(entry?.anchorAt).toBe(now.toISOString());
    expect(entry?.lastRun).toBe(lastRun.toISOString());
    expect(entry?.nextRun).toBe('2026-11-19T18:00:00.000Z');
  });

  it('skip 到点时试派过、迟到 10 分钟：照旧留在 due 里重试', () => {
    const table = createScheduleTable({ now: t0 });
    const lastRun = new Date('2026-11-17T18:00:00.000Z');
    const planned = new Date('2026-11-18T18:00:00.000Z');
    const added = table.add(
      minuteTask({ id: 'busy-skip', cron: '0 18 * * *', timezone: 'UTC', catchUp: 'skip' }),
      lastRun,
    );
    table.markRun(added.id, lastRun);
    const now = new Date('2026-11-18T18:10:00.000Z');

    const due = table.due(now, new Map([[added.id, planned.getTime()]]));
    expect(due.map((entry) => entry.id)).toEqual([added.id]);
    expect(due[0]?.nextRun).toBe(planned.toISOString());
    expect(table.list()[0]?.anchorAt).toBe(null);
  });

  it('anchorAt 参与下一次运行时间推算，且能随存档重建', () => {
    const original = createScheduleTable({ now: t0 });
    const added = original.add(minuteTask({ id: 'anchored' }), t0);
    original.markRun(added.id, t1);
    original.missedOnStartup(t2);

    expect(original.list()[0]?.lastRun).toBe(t1.toISOString());
    expect(original.list()[0]?.anchorAt).toBe(t2.toISOString());
    expect(original.list()[0]?.nextRun).toBe(t3.toISOString());

    const saved = JSON.parse(JSON.stringify(original.toJSON())) as unknown[];
    const restored = createScheduleTable({ now: t0, initial: saved });
    expect(restored.skipped).toEqual([]);
    expect(restored.toJSON()).toEqual(original.toJSON());
    expect(restored.list()[0]?.nextRun).toBe(t3.toISOString());
  });

  it('toJSON 存档再重建，条目和字段都不变', () => {
    const original = createScheduleTable({ now: t0 });
    const added = original.add(
      minuteTask({
        id: 'saved',
        catchUp: 'latest',
        sessionMode: 'resume',
        sessionId: 'session-1',
        worktree: 'wt',
      }),
      t0,
    );
    original.markRun(added.id, t1);
    original.pause(added.id);
    original.resume(added.id, t2);

    const saved = JSON.parse(JSON.stringify(original.toJSON())) as unknown[];
    const restored = createScheduleTable({ now: t0, initial: saved });

    expect(restored.skipped).toEqual([]);
    expect(restored.toJSON()).toEqual(original.toJSON());
    expect(restored.list()).toEqual(original.list());
    expect(restored.toJSON()[0]?.resumedAt).toBe(t2.toISOString());
    expect(restored.toJSON()[0]?.worktree).toBe('wt');
    expect(restored.toJSON()[0]?.catchUp).toBe('latest');
  });

  it('initial 里的坏条目被跳过，并记下 id 和中文原因', () => {
    const table = createScheduleTable({
      now: t0,
      initial: [
        { ...minuteTask(), id: 'good', createdAt: t0.toISOString() },
        { ...minuteTask({ cron: '0 9 *' }), id: 'bad-cron', createdAt: t0.toISOString() },
        {
          ...minuteTask({ sessionMode: 'resume' }),
          id: 'bad-session',
          createdAt: t0.toISOString(),
        },
        { ...minuteTask(), createdAt: t0.toISOString() },
      ],
    });

    expect(table.list().map((entry) => entry.id)).toEqual(['good']);
    expect(table.skipped).toHaveLength(3);
    expect(table.skipped[0]?.id).toBe('bad-cron');
    expect(table.skipped[0]?.reason).toMatch(/cron 表达式.*不合法/);
    expect(table.skipped[1]?.id).toBe('bad-session');
    expect(table.skipped[1]?.reason).toMatch(/sessionId/);
    expect(table.skipped[2]?.id).toBe('(无 id)');
    expect(table.skipped[2]?.reason).toMatch(/id 必须是非空字符串/);
  });

  it('setCatchUp 把档位改成 latest，存档和补跑计算都跟着变', () => {
    const table = createScheduleTable({ now: t0 });
    const added = table.add(minuteTask({ catchUp: 'skip' }), t0);
    expect(added.catchUp).toBe('skip');
    expect(table.missedCatchUps(t3)).toEqual([]);

    const changed = table.setCatchUp(added.id, 'latest');

    expect(changed.id).toBe(added.id);
    expect(changed.catchUp).toBe('latest');
    expect(changed.nextRun).toBe(t1.toISOString());
    expect(table.list()[0]?.catchUp).toBe('latest');
    expect(table.toJSON()[0]?.catchUp).toBe('latest');
    const missed = table.missedCatchUps(t3);
    expect(missed).toHaveLength(1);
    expect(missed[0]?.entry.id).toBe(added.id);
  });

  it('setCatchUp 不认的档位当场拒，条目保持原档位', () => {
    const table = createScheduleTable({ now: t0 });
    const added = table.add(minuteTask({ catchUp: 'skip' }), t0);

    expect(() => table.setCatchUp(added.id, 'all' as never)).toThrowError(/catchUp 只认/);
    expect(table.list()[0]?.catchUp).toBe('skip');
    expect(table.toJSON()[0]?.catchUp).toBe('skip');
  });
});

/**
 * 「立即跑一次」和「继续」当场跑：用假时钟固定现在，检查派活载荷、运行记录和下一次时刻。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { baseRecord, makeScheduleHarness } from '../../tests/unit/helpers/schedule-harness';

// 条目 09:30 建、每天 09:00 跑；现在是同一天 10:00，没有漏跑的。
const CREATED_AT = '2026-12-01T09:30:00.000Z';
const NOW = '2026-12-01T10:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const TOMORROW_NINE = '2026-12-02T09:00:00.000Z';

describe('schedule 立即跑一次', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('当场派一次，记一条手动运行，任务中心确认后记 lastRun，下一次仍按时间表', async () => {
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT })],
    });

    const reply = await harness.command('schedule-run-now', { id: 'daily' });

    expect(reply['ok']).toBeUndefined();
    expect(harness.dispatched).toHaveLength(1);
    expect(harness.dispatched[0]?.['taskId']).toBe(`sched-daily-${NOW_MS}`);
    expect(harness.dispatched[0]?.['text']).toBe('只回一句定时任务跑了');
    const view = harness.latest().find((item) => item.id === 'daily');
    expect(view?.runs?.map((run) => [run.trigger, run.status])).toEqual([['manual', 'running']]);
    expect(view?.runs?.[0]?.plannedAt).toBe(NOW);
    expect(harness.runs.get(`sched-daily-${NOW_MS}`)?.trigger).toBe('manual');

    await harness.board([{ id: `sched-daily-${NOW_MS}`, status: 'running' }]);

    const settled = harness.latest().find((item) => item.id === 'daily');
    expect(settled?.lastRun).toBe(NOW);
    expect(settled?.nextRun).toBe(TOMORROW_NINE);
    expect(harness.rows.get('daily')?.lastRun).toBe(NOW);
  });

  it('成员正忙：回执带 ok:false 和原因，不记运行记录、不动 lastRun', async () => {
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT })],
    });
    harness.dispatchReply.value = { ok: false, reason: 'busy' };

    const reply = await harness.command('schedule-run-now', { id: 'daily' });

    expect(reply['ok']).toBe(false);
    expect(String(reply['error'])).toContain('正忙');
    expect(harness.runs.size).toBe(0);
    expect(harness.latest()[0]?.runs ?? []).toEqual([]);
    expect(harness.latest()[0]?.lastRun).toBeNull();
  });

  it('上一次还没等到任务中心确认：第二次点不重派', async () => {
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT })],
    });

    await harness.command('schedule-run-now', { id: 'daily' });
    vi.setSystemTime(new Date(NOW_MS + 2_000));
    const second = await harness.command('schedule-run-now', { id: 'daily' });

    expect(second['ok']).toBe(false);
    expect(String(second['error'])).toContain('还没确认收到');
    expect(harness.dispatched).toHaveLength(1);
  });

  it('派活整体暂停时不跑，回执说清楚要先恢复派活', async () => {
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT })],
    });
    harness.dispatchPaused.value = true;

    const reply = await harness.command('schedule-run-now', { id: 'daily' });

    expect(reply['ok']).toBe(false);
    expect(String(reply['error'])).toContain('先恢复派活');
    expect(harness.dispatched).toHaveLength(0);
  });

  it('找不到的条目回 ok:false', async () => {
    const harness = await makeScheduleHarness();

    const reply = await harness.command('schedule-run-now', { id: 'nope' });

    expect(reply['ok']).toBe(false);
    expect(String(reply['error'])).toContain('找不到调度条目');
  });

  it('暂停着的条目也能立即跑一次，跑完仍是暂停，不排下一次', async () => {
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT, paused: true })],
    });

    await harness.command('schedule-run-now', { id: 'daily' });
    await harness.board([{ id: `sched-daily-${NOW_MS}`, status: 'running' }]);

    const view = harness.latest()[0];
    expect(harness.dispatched).toHaveLength(1);
    expect(view?.paused).toBe(true);
    expect(view?.nextRun).toBeNull();
    expect(view?.runs?.[0]?.trigger).toBe('manual');
  });
});

describe('schedule 继续时当场跑一次', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('暂停后点继续：当场派一次（记成 resume），再按时间表排下一次', async () => {
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT, paused: true })],
    });

    const reply = await harness.command('schedule-resume', { id: 'daily' });
    await harness.board([{ id: `sched-daily-${NOW_MS}`, status: 'running' }]);

    expect(reply['ok']).toBeUndefined();
    expect(harness.dispatched.map((item) => item['taskId'])).toEqual([`sched-daily-${NOW_MS}`]);
    const view = harness.latest()[0];
    expect(view?.paused).toBe(false);
    expect(view?.runs?.[0]?.trigger).toBe('resume');
    expect(view?.lastRun).toBe(NOW);
    expect(view?.nextRun).toBe(TOMORROW_NINE);
  });

  it('runNow:false 只恢复不跑', async () => {
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT, paused: true })],
    });

    await harness.command('schedule-resume', { id: 'daily', runNow: false });

    expect(harness.dispatched).toHaveLength(0);
    expect(harness.latest()[0]?.paused).toBe(false);
    expect(harness.latest()[0]?.nextRun).toBe(TOMORROW_NINE);
  });

  it('继续时成员正忙：继续照样办成，只发一条提醒说这次没跑', async () => {
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT, paused: true })],
    });
    harness.dispatchReply.value = { ok: false, reason: 'busy' };

    const reply = await harness.command('schedule-resume', { id: 'daily' });

    expect(reply['ok']).toBeUndefined();
    expect(harness.latest()[0]?.paused).toBe(false);
    const notice = harness.notices().find((item) => String(item['message']).includes('已继续'));
    expect(String(notice?.['message'])).toContain('这次没跑');
    expect(harness.runs.size).toBe(0);
  });
});

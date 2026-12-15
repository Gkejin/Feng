/**
 * 改已有任务（不删了重建）和历次运行记录：用假时钟固定现在。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEDULE_RUN_HISTORY_LIMIT, scheduledResultBody } from '@feng/contracts';
import type { ScheduleRunRecord } from '@feng/contracts';
import {
  ATTENTION_EVENT,
  baseRecord,
  makeScheduleHarness,
} from '../../tests/unit/helpers/schedule-harness';

const CREATED_AT = '2026-12-01T09:30:00.000Z';
const NOW = '2026-12-01T10:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const TASK = `sched-daily-${NOW_MS}`;

function seededRun(index: number): ScheduleRunRecord {
  const at = new Date(Date.parse('2026-10-01T09:00:00.000Z') + index * 86_400_000).toISOString();
  const taskId = `sched-daily-${Date.parse(at)}`;
  return {
    id: taskId,
    scheduleId: 'daily',
    taskId,
    sessionId: taskId,
    trigger: 'scheduled',
    plannedAt: at,
    startedAt: at,
    status: 'done',
    finishedAt: at,
    result: `第 ${index} 次`,
    error: null,
  };
}

describe('schedule 改已有任务', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('改内容和名字：id、创建时间、lastRun、运行记录都不变', async () => {
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT, lastRun: '2026-12-01T09:00:00.000Z' })],
      seedRuns: [seededRun(1)],
    });

    const reply = await harness.command('schedule-update', {
      id: 'daily',
      text: '换成汇总昨天的提交',
      name: '  每日汇总  ',
    });

    expect(reply['ok']).toBeUndefined();
    const view = harness.latest()[0];
    expect(view?.id).toBe('daily');
    expect(view?.text).toBe('换成汇总昨天的提交');
    expect(view?.name).toBe('每日汇总');
    expect(view?.createdAt).toBe(CREATED_AT);
    expect(view?.lastRun).toBe('2026-12-01T09:00:00.000Z');
    expect(view?.runs).toHaveLength(1);
    expect(harness.rows.get('daily')?.text).toBe('换成汇总昨天的提交');
    expect(harness.rows.get('daily')?.name).toBe('每日汇总');
  });

  it('改时间：从改的这一刻起按新时间算，不把改之前的时刻当成漏跑补出来', async () => {
    const harness = await makeScheduleHarness({
      seed: [
        baseRecord('daily', {
          createdAt: '2026-11-01T00:00:00.000Z',
          lastRun: '2026-11-30T09:00:00.000Z',
        }),
      ],
    });

    await harness.command('schedule-update', { id: 'daily', cron: '0 8 * * *', catchUp: 'latest' });
    await harness.tick();

    const view = harness.latest()[0];
    expect(view?.cron).toBe('0 8 * * *');
    expect(view?.catchUp).toBe('latest');
    expect(view?.anchorAt).toBe(NOW);
    expect(view?.nextRun).toBe('2026-12-02T08:00:00.000Z');
    expect(harness.dispatched).toHaveLength(0);
  });

  it('改坏了（cron 写错）：回执带原因，原条目和存档都不动', async () => {
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT })],
    });

    const reply = await harness.command('schedule-update', { id: 'daily', cron: '0 9 *' });

    expect(reply['ok']).toBe(false);
    expect(String(reply['error'])).toContain('cron');
    expect(harness.latest()[0]?.cron).toBe('0 9 * * *');
    expect(harness.rows.get('daily')?.cron).toBe('0 9 * * *');
  });

  it('什么都没给、或给了不认识的补做选项：不改', async () => {
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT })],
    });

    const empty = await harness.command('schedule-update', { id: 'daily' });
    const badCatchUp = await harness.command('schedule-update', { id: 'daily', catchUp: 'all' });

    expect(empty['ok']).toBe(false);
    expect(String(empty['error'])).toContain('没有要改的内容');
    expect(badCatchUp['ok']).toBe(false);
    expect(harness.rows.get('daily')?.catchUp).toBe('skip');
  });

  it('不填时区新建的条目按本机时区存成 local', async () => {
    const harness = await makeScheduleHarness();

    await harness.command('schedule-add', {
      id: 'local-one',
      cron: '0 9 * * *',
      text: '本机时区',
      memberId: 'feng',
    });

    expect(harness.latest()[0]?.timezone).toBe('local');
    expect(harness.latest()[0]?.nextRun).not.toBeNull();
  });
});

describe('schedule 历次运行记录', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function ranOnce() {
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT })],
    });
    await harness.command('schedule-run-now', { id: 'daily' });
    await harness.board([{ id: TASK, status: 'running' }]);
    return harness;
  }

  it('成员交回做完：记成做完，结果只留正文，不带交回格式的字样', async () => {
    const harness = await ranOnce();
    vi.setSystemTime(new Date(NOW_MS + 60_000));

    await harness.emit(ATTENTION_EVENT, {
      sessionId: TASK,
      reason: 'completed',
      lastReply:
        '状态：做完\n\n今天有 3 个新提交。\n\n说法提醒：别说「已完成」。\n照规矩写。\n\n明天继续。',
    });

    const run = harness.latest()[0]?.runs?.[0];
    expect(run?.status).toBe('done');
    expect(run?.result).toBe('今天有 3 个新提交。\n\n明天继续。');
    expect(run?.finishedAt).toBe(new Date(NOW_MS + 60_000).toISOString());
    expect(harness.runs.get(TASK)?.status).toBe('done');
  });

  it('成员交回「没做完」：记成没成，原因单独放', async () => {
    const harness = await ranOnce();

    await harness.emit(ATTENTION_EVENT, {
      sessionId: TASK,
      reason: 'completed',
      lastReply: '状态：没做完：仓库拉不下来\n\n试了两次都超时。',
    });

    const run = harness.latest()[0]?.runs?.[0];
    expect(run?.status).toBe('failed');
    expect(run?.error).toBe('仓库拉不下来');
    expect(run?.result).toBe('试了两次都超时。');
  });

  it('成员会话中途断了：记成没成', async () => {
    const harness = await ranOnce();

    await harness.emit(ATTENTION_EVENT, {
      sessionId: TASK,
      reason: 'aborted',
      title: '成员退出了',
    });

    expect(harness.latest()[0]?.runs?.[0]?.status).toBe('failed');
    expect(harness.latest()[0]?.runs?.[0]?.error).toBe('成员退出了');
  });

  it('等批准这类提醒不收尾', async () => {
    const harness = await ranOnce();

    await harness.emit(ATTENTION_EVENT, { sessionId: TASK, reason: 'permission' });

    expect(harness.latest()[0]?.runs?.[0]?.status).toBe('running');
  });

  it('任务中心先回做完、成员交回后补上正文；被取消的记成没成', async () => {
    const harness = await ranOnce();

    await harness.board([{ id: TASK, status: 'done' }]);
    expect(harness.latest()[0]?.runs?.[0]?.status).toBe('done');
    expect(harness.latest()[0]?.runs?.[0]?.result).toBeNull();

    await harness.emit(ATTENTION_EVENT, {
      sessionId: TASK,
      reason: 'completed',
      lastReply: '**状态：做完**\n结果在这。',
    });
    expect(harness.latest()[0]?.runs?.[0]?.result).toBe('结果在这。');

    vi.setSystemTime(new Date(NOW_MS + 3_600_000));
    await harness.command('schedule-run-now', { id: 'daily' });
    const second = `sched-daily-${NOW_MS + 3_600_000}`;
    await harness.board([{ id: second, status: 'cancelled' }]);
    const runs = harness.latest()[0]?.runs ?? [];
    expect(runs.map((run) => run.id)).toEqual([second, TASK]);
    expect(runs[0]?.status).toBe('failed');
    expect(runs[0]?.error).toContain('取消');
  });

  it('每条最多留 50 次：超出从最早的删，存档里一起删', async () => {
    const seedRuns = Array.from({ length: SCHEDULE_RUN_HISTORY_LIMIT }, (_, index) =>
      seededRun(index),
    );
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT })],
      seedRuns,
    });

    await harness.command('schedule-run-now', { id: 'daily' });

    const runs = harness.latest()[0]?.runs ?? [];
    expect(runs).toHaveLength(SCHEDULE_RUN_HISTORY_LIMIT);
    expect(runs[0]?.id).toBe(TASK);
    expect(harness.removedRunIds).toEqual([seedRuns[0]?.id]);
    expect(harness.runs.has(seedRuns[0]?.id ?? '')).toBe(false);
  });

  it('重启后从存档读回运行记录，按次新到旧排；删条目连记录一起删', async () => {
    const seedRuns = [seededRun(1), seededRun(2)];
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT })],
      seedRuns,
    });

    expect(harness.latest()[0]?.runs?.map((run) => run.result)).toEqual(['第 2 次', '第 1 次']);

    await harness.command('schedule-remove', { id: 'daily' });
    expect(harness.latest()).toEqual([]);
    expect(harness.runs.size).toBe(0);
  });

  it('老宿主没有运行记录口子：照样能跑，记录只在内存里', async () => {
    const harness = await makeScheduleHarness({
      seed: [baseRecord('daily', { createdAt: CREATED_AT })],
      withRuns: false,
    });

    await harness.command('schedule-run-now', { id: 'daily' });

    expect(harness.dispatched).toHaveLength(1);
    expect(harness.latest()[0]?.runs?.[0]?.status).toBe('running');
  });
});

describe('scheduledResultBody 只留正文', () => {
  it('去掉状态行、说法提醒段和思考段，代码块里的不动', () => {
    const raw = [
      '<think>先想想</think>',
      '> **状态：做完**',
      '',
      '正文第一段。',
      '',
      '说法提醒：注意措辞',
      '第二行提醒',
      '',
      '```',
      '状态：做完',
      '```',
      '',
      '',
      '',
      '最后一段。',
    ].join('\n');

    expect(scheduledResultBody(raw)).toBe('正文第一段。\n\n```\n状态：做完\n```\n\n最后一段。');
  });

  it('不是字符串或只有交回格式时回空串', () => {
    expect(scheduledResultBody(undefined)).toBe('');
    expect(scheduledResultBody('状态：做完')).toBe('');
  });
});

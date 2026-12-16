/**
 * 定时任务运行记录的存档：老库升级后旧条目一条不丢，运行记录能写、读、删，删条目连记录一起删。
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { removeTempDirSync } from './helpers/remove-temp-dir';
import {
  createSchedulesStore,
  openStore,
  type ScheduleRunRecord,
  type Store,
} from '../../packages/store/src/index';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const RUNS_MIGRATION = '022-schedule-runs.sql';
const temporaryDirs: string[] = [];
const openedStores: Store[] = [];

function scratch(): string {
  const dir = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}schedule-runs-`),
  );
  temporaryDirs.push(dir);
  return dir;
}

function open(path: string, dir: string): Store {
  const store = openStore(path, dir);
  openedStores.push(store);
  return store;
}

function run(id: string, overrides: Partial<ScheduleRunRecord> = {}): ScheduleRunRecord {
  return {
    id,
    scheduleId: 's1',
    taskId: id,
    sessionId: id,
    trigger: 'manual',
    plannedAt: '2026-12-01T10:00:00.000Z',
    startedAt: '2026-12-01T10:00:00.000Z',
    status: 'running',
    finishedAt: null,
    result: null,
    error: null,
    ...overrides,
  };
}

afterEach(() => {
  for (const store of openedStores.splice(0)) store.close();
  for (const dir of temporaryDirs.splice(0)) removeTempDirSync(dir);
});

describe('定时任务存档升级', () => {
  it('升级前存的条目升级后原样还在，新加的名字和结果会话为空', () => {
    const dir = scratch();
    const oldMigrations = join(dir, 'old-migrations');
    mkdirSync(oldMigrations);
    for (const name of readdirSync(migrationsDir)) {
      if (name.endsWith('.sql') && name < RUNS_MIGRATION) {
        copyFileSync(join(migrationsDir, name), join(oldMigrations, name));
      }
    }
    const dbPath = join(dir, 'feng.db');
    const old = open(dbPath, oldMigrations);
    old.db
      .prepare(
        `INSERT INTO schedules (id, cron, timezone, text, member_id, session_mode, session_id,
          worktree, catch_up, paused, created_at, last_run, resumed_at, anchor_at)
         VALUES ('old', '0 9 * * *', 'Asia/Shanghai', '老条目', 'feng', 'new', NULL,
          NULL, 'latest', 0, '2026-11-01T00:00:00.000Z', '2026-11-30T01:00:00.000Z', NULL, NULL)`,
      )
      .run();
    old.close();
    openedStores.splice(openedStores.indexOf(old), 1);

    const upgraded = open(dbPath, migrationsDir);
    const schedules = createSchedulesStore(upgraded);

    expect(schedules.list()).toEqual([
      {
        id: 'old',
        name: null,
        cron: '0 9 * * *',
        timezone: 'Asia/Shanghai',
        text: '老条目',
        memberId: 'feng',
        sessionMode: 'new',
        sessionId: null,
        resultSessionId: null,
        worktree: null,
        catchUp: 'latest',
        paused: false,
        createdAt: '2026-11-01T00:00:00.000Z',
        lastRun: '2026-11-30T01:00:00.000Z',
        resumedAt: null,
        anchorAt: null,
      },
    ]);
    expect(schedules.listRuns?.()).toEqual([]);
  });
});

describe('定时任务运行记录存档', () => {
  function fresh() {
    const store = open(join(scratch(), 'feng.db'), migrationsDir);
    return createSchedulesStore(store);
  }

  it('名字和结果会话存得住', () => {
    const schedules = fresh();
    schedules.put({
      id: 's1',
      name: '每日汇总',
      cron: '0 9 * * *',
      timezone: 'local',
      text: '汇总',
      memberId: 'feng',
      sessionMode: 'new',
      sessionId: null,
      resultSessionId: 'session-9',
      worktree: null,
      catchUp: 'skip',
      paused: false,
      createdAt: '2026-12-01T00:00:00.000Z',
      lastRun: null,
      resumedAt: null,
      anchorAt: null,
    });

    expect(schedules.list()[0]?.name).toBe('每日汇总');
    expect(schedules.list()[0]?.resultSessionId).toBe('session-9');
    expect(schedules.list()[0]?.timezone).toBe('local');
  });

  it('运行记录能写、改、读、按 id 删', () => {
    const schedules = fresh();

    schedules.putRun?.(run('r1'));
    schedules.putRun?.(run('r2', { startedAt: '2026-12-01T11:00:00.000Z' }));
    schedules.putRun?.(
      run('r1', { status: 'done', finishedAt: '2026-12-01T10:05:00.000Z', result: '正文' }),
    );

    expect(schedules.listRuns?.().map((item) => [item.id, item.status, item.result])).toEqual([
      ['r1', 'done', '正文'],
      ['r2', 'running', null],
    ]);

    schedules.removeRuns?.('s1', ['r1']);
    expect(schedules.listRuns?.().map((item) => item.id)).toEqual(['r2']);
  });

  it('删条目时它的运行记录一起删，别的条目的不动', () => {
    const schedules = fresh();
    const base = {
      cron: '0 9 * * *',
      timezone: 'local',
      text: '汇总',
      memberId: 'feng',
      sessionMode: 'new' as const,
      sessionId: null,
      resultSessionId: null,
      worktree: null,
      catchUp: 'skip' as const,
      paused: false,
      createdAt: '2026-12-01T00:00:00.000Z',
      lastRun: null,
      resumedAt: null,
      anchorAt: null,
      name: null,
    };
    schedules.put({ ...base, id: 's1' });
    schedules.put({ ...base, id: 's2' });
    schedules.putRun?.(run('r1'));
    schedules.putRun?.(run('r2', { scheduleId: 's2' }));

    expect(schedules.remove('s1')).toBe(true);

    expect(schedules.list().map((item) => item.id)).toEqual(['s2']);
    expect(schedules.listRuns?.().map((item) => item.id)).toEqual(['r2']);
  });
});

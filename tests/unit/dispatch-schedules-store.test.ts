import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { removeTempDirSync } from './helpers/remove-temp-dir';
import {
  createSchedulesStore,
  openStore,
  SCHEDULES_STORE_SERVICE,
  type ScheduleRecord,
  type Store,
} from '../../packages/store/src/index';

const root = fileURLToPath(new URL('../../', import.meta.url));
const migrationsDir = join(root, 'packages/store/migrations');
const temporaryDirs: string[] = [];
const openedStores: Store[] = [];

function makeStore(): { store: Store; schedules: ReturnType<typeof createSchedulesStore> } {
  const scratch = mkdtempSync(
    join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}m19-schedules-`),
  );
  temporaryDirs.push(scratch);
  const store = openStore(join(scratch, 'schedules.db'), migrationsDir);
  openedStores.push(store);
  return { store, schedules: createSchedulesStore(store) };
}

function record(overrides: Partial<ScheduleRecord> = {}): ScheduleRecord {
  return {
    id: 's1',
    name: null,
    cron: '*/1 * * * *',
    timezone: 'Asia/Shanghai',
    text: '检查队列',
    memberId: 'member-1',
    sessionMode: 'new',
    sessionId: null,
    resultSessionId: null,
    worktree: null,
    catchUp: 'latest',
    paused: false,
    createdAt: '2026-11-19T00:00:00.000Z',
    lastRun: null,
    resumedAt: null,
    anchorAt: null,
    ...overrides,
  };
}

afterEach(() => {
  for (const store of openedStores.splice(0)) {
    store.close();
  }
  for (const dir of temporaryDirs.splice(0)) {
    removeTempDirSync(dir);
  }
});

describe('M19 调度存档 store', () => {
  it('服务名固定为 dispatch:schedules-store', () => {
    expect(SCHEDULES_STORE_SERVICE).toBe('dispatch:schedules-store');
  });

  it('对真的 SQLite 做增改删，整条按 id 覆盖', () => {
    const { store, schedules } = makeStore();
    expect(schedules.list()).toEqual([]);

    const first = record();
    schedules.put(first);
    expect(schedules.list()).toEqual([first]);

    const updated = record({
      text: '改过的检查',
      paused: true,
      lastRun: '2026-11-19T00:05:00.000Z',
      resumedAt: '2026-11-19T00:06:00.000Z',
      anchorAt: '2026-11-19T00:07:00.000Z',
    });
    schedules.put(updated);
    expect(schedules.list()).toEqual([updated]);

    schedules.put(record({ id: 's2', createdAt: '2026-11-19T00:01:00.000Z' }));
    expect(schedules.list().map((item) => item.id)).toEqual(['s1', 's2']);

    expect(schedules.remove('s1')).toBe(true);
    expect(schedules.remove('s1')).toBe(false);
    expect(schedules.list().map((item) => item.id)).toEqual(['s2']);

    const raw = store.db
      .prepare("SELECT created_at, last_run FROM schedules WHERE id = 's2'")
      .get() as { created_at: string; last_run: string | null };
    expect(raw.created_at).toBe('2026-11-19T00:01:00.000Z');
    expect(raw.last_run).toBeNull();
  });

  it('upsert 是 put 的别名', () => {
    const { schedules } = makeStore();
    const item = record({ id: 'alias', text: '别名写入' });
    schedules.upsert(item);
    expect(schedules.list()).toEqual([item]);
  });
});

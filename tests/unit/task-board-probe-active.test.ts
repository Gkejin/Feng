import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * 走查 55：任务中心探测只看活跃件。
 * 1. 轻量戳和按件重读只扫 (id, rev) 覆盖索引，不顺着 data 大字段的溢出页读；
 * 2. 已结束满三天的件挪进归档表，活跃表只剩没结束和近期结束的，挪的时候一件不丢；
 * 3. 指着老件的（上级、依赖、重开）照常能用：挪不走，或者先原样挪回来。
 */

const { createTaskCenterStore, openStore } = await import('../../packages/store/src/index');
const { createCenterService, ARCHIVE_AFTER_MS } =
  (await import('../../plugins/task-board/center-service.mjs')) as unknown as {
    createCenterService: (options: unknown) => ServiceLike;
    ARCHIVE_AFTER_MS: number;
  };

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const START = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

interface TaskView {
  id: string;
  status: string;
  title?: string;
}
interface Result {
  ok: boolean;
  error: string;
  task?: { id: string };
}
interface ServiceLike {
  view(): { tasks: TaskView[] };
  reload(force?: boolean): boolean;
  publish(actor: unknown, input: unknown): Result;
  cancel(actor: unknown, input: unknown): Result;
  reassign(actor: unknown, input: unknown): Result;
  archiveFinished(options?: { olderThanMs?: number; limit?: number }): {
    archived: number;
    more: boolean;
  };
}

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function harness() {
  const dir = mkdtempSync(join(tmpdir(), 'task-board-probe-active-'));
  tempDirs.push(dir);
  const db = openStore(join(dir, 'center.db'), migrationsDir);
  const store = createTaskCenterStore(db);
  const clock = { now: START };
  const service = createCenterService({ store, now: () => clock.now, backgroundTasks: false });
  return { db, store, clock, service };
}

function input(title: string, extra: Record<string, unknown> = {}) {
  return {
    title,
    goal: '把探测压下来',
    steps: ['第一步'],
    verify: '跑测试全过',
    writeScope: [`src/${title}.ts`],
    ...extra,
  };
}

function publish(service: ServiceLike, title: string, extra: Record<string, unknown> = {}) {
  const result = service.publish(scheduler, input(title, extra));
  expect(result.error).toBe('');
  return result.task!.id;
}

function cancel(service: ServiceLike, taskId: string) {
  expect(service.cancel(scheduler, { taskId, reason: '不做了' }).ok).toBe(true);
}

function ids(service: ServiceLike): string[] {
  return service.view().tasks.map((task) => task.id);
}

describe('任务中心探测只扫索引', () => {
  it('轻量戳和按件重读的两条 SQL 都走 (id, rev) 覆盖索引，不读 data', () => {
    const h = harness();
    try {
      const planOf = (sql: string) =>
        (h.db.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[])
          .map((row) => row.detail)
          .join(' | ');
      expect(planOf('SELECT COUNT(*), SUM(rev) FROM task_center_tasks')).toContain(
        'COVERING INDEX task_center_tasks_rev',
      );
      expect(planOf('SELECT id, rev FROM task_center_tasks')).toContain(
        'COVERING INDEX task_center_tasks_rev',
      );
    } finally {
      h.db.close();
    }
  });
});

describe('已结束满三天的件挪进归档', () => {
  it('老的已结束件挪走，近期结束和没结束的留着；挪走的件内容原样在归档里', () => {
    const h = harness();
    try {
      const old1 = publish(h.service, 'old1');
      const old2 = publish(h.service, 'old2');
      cancel(h.service, old1);
      cancel(h.service, old2);
      h.clock.now = START + 2 * DAY;
      const recent = publish(h.service, 'recent');
      cancel(h.service, recent);
      const open = publish(h.service, 'open');
      h.clock.now = START + ARCHIVE_AFTER_MS + DAY;

      const result = h.service.archiveFinished();
      expect(result).toEqual({ archived: 2, more: false });
      expect(ids(h.service).sort()).toEqual([recent, open].sort());
      expect(h.store.probeStamp().count).toBe(2);
      expect(h.store.archiveStamp().count).toBe(2);
      const archived = h.store.archivedByIds([old1, old2]) as TaskView[];
      expect(archived.map((task) => task.title).sort()).toEqual(['old1', 'old2']);
      expect(archived.every((task) => task.status === 'cancelled')).toBe(true);
      // 再挪一轮：没有可挪的了，什么都不动。
      expect(h.service.archiveFinished()).toEqual({ archived: 0, more: false });

      // 另一份服务（重启、派活直写桥）从库里读：只读到活跃表那两件，归档的不进内存。
      const fresh = createCenterService({
        store: createTaskCenterStore(h.db),
        now: () => h.clock.now,
      });
      expect(ids(fresh).sort()).toEqual([recent, open].sort());
    } finally {
      h.db.close();
    }
  });

  it('积压多的分批挪，一批挪完回 more，接着挪直到挪完', () => {
    const h = harness();
    try {
      const all: string[] = [];
      for (let index = 0; index < 5; index += 1) {
        const id = publish(h.service, `t${index}`);
        cancel(h.service, id);
        all.push(id);
      }
      h.clock.now = START + ARCHIVE_AFTER_MS + DAY;
      expect(h.service.archiveFinished({ limit: 2 })).toEqual({ archived: 2, more: true });
      expect(h.service.archiveFinished({ limit: 2 })).toEqual({ archived: 2, more: true });
      expect(h.service.archiveFinished({ limit: 2 })).toEqual({ archived: 1, more: false });
      expect(ids(h.service)).toEqual([]);
      expect(h.store.archiveStamp().count).toBe(5);
      // 归档按结束时间新的在前取页：五件一件不少。
      const page = h.store.archivedPage(0, 10) as TaskView[];
      expect(page.map((task) => task.id).sort()).toEqual([...all].sort());
    } finally {
      h.db.close();
    }
  });

  it('还被没结束的件当依赖、当上级的老件不挪', () => {
    const h = harness();
    try {
      const dep = publish(h.service, 'dep');
      cancel(h.service, dep);
      const parent = publish(h.service, 'parent');
      const child = publish(h.service, 'child', {
        parentId: parent,
        writeScope: ['src/parent.ts'],
      });
      cancel(h.service, parent);
      h.clock.now = START + ARCHIVE_AFTER_MS + DAY;
      // 新件依赖那件老的已结束件（作废的依赖照样能挂上）。
      const user = publish(h.service, 'user', { dependsOn: [dep] });
      const before = ids(h.service).sort();

      h.service.archiveFinished();
      expect(ids(h.service)).toEqual(expect.arrayContaining([dep, user]));
      // 上级作废时下级跟着作废：一家子都结束了就整家一起挪，不留下指空的下级。
      const remaining = ids(h.service);
      expect(before).toEqual(expect.arrayContaining([parent, child]));
      expect(remaining).not.toContain(parent);
      expect(remaining).not.toContain(child);
      expect(h.store.archiveStamp().count).toBe(2);
    } finally {
      h.db.close();
    }
  });

  it('重开归档里的老件：先原样挪回活跃表，再照常重开', () => {
    const h = harness();
    try {
      const old = publish(h.service, 'old');
      cancel(h.service, old);
      h.clock.now = START + ARCHIVE_AFTER_MS + DAY;
      expect(h.service.archiveFinished().archived).toBe(1);
      expect(ids(h.service)).toEqual([]);

      const reopened = h.service.reassign(scheduler, { taskId: old });
      expect(reopened.error).toBe('');
      expect(h.service.view().tasks.find((task) => task.id === old)?.status).toBe('open');
      expect(h.store.archiveStamp().count).toBe(0);
    } finally {
      h.db.close();
    }
  });

  it('挪的时候别处刚改过其中一件：整批不挪，一件都不丢', () => {
    const h = harness();
    try {
      const a = publish(h.service, 'a');
      const b = publish(h.service, 'b');
      cancel(h.service, a);
      cancel(h.service, b);
      // 直接拿库：按旧 rev 挪，b 的 rev 对不上。
      const revs = h.store.load().taskRevs;
      const result = h.store.archiveTasks(
        [
          {
            id: a,
            rev: revs[a]!,
            view: { id: a },
            status: 'cancelled',
            finishedAt: START,
            order: 1,
          },
          {
            id: b,
            rev: revs[b]! - 1,
            view: { id: b },
            status: 'cancelled',
            finishedAt: START,
            order: 2,
          },
        ],
        START,
      );
      expect(result).toEqual({ ok: false, conflicts: [b] });
      expect(h.store.probeStamp().count).toBe(2);
      expect(h.store.archiveStamp().count).toBe(0);
    } finally {
      h.db.close();
    }
  });
});

interface ServerState {
  state: {
    center: {
      finishedTotal: number;
      lastResult: Record<string, unknown>;
    };
    reports: { stats: { byType: { name: string; tasks: number }[] } };
  };
}

const { default: applyServer } = (await import(
  new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href
)) as { default: (ctx: unknown, resources: unknown) => unknown };

/** 起任务板服务：存档用真库，定时器只记下来、由测试手动到点。 */
function startServer(store: unknown) {
  const states: ServerState[] = [];
  const timeouts: { delay: number; run: () => void }[] = [];
  let handler: (payload: unknown) => void = () => undefined;
  const ctx = {
    on(event: string, listener: (payload: unknown) => void) {
      if (event === 'task-board/command') handler = listener;
      return () => undefined;
    },
    emit(event: string, payload: unknown) {
      if (event === 'task-board/state') states.push(payload as ServerState);
    },
    effect(fn: () => void) {
      fn();
    },
    fs: () => undefined,
    'settings:service': { all: () => ({ values: {} }) },
    'task-center:store': store,
  };
  const resources = {
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: (run: () => void, delay: number) => {
        timeouts.push({ delay, run });
        return { dispose: () => undefined };
      },
    },
    provide: () => () => undefined,
  };
  void applyServer(ctx, resources);
  const command = (action: string, input: Record<string, unknown>) => {
    handler({ op: 'center', action, requestId: `r-${action}`, actor: { role: 'user' }, input });
    return states.at(-1)!.state.center.lastResult;
  };
  return { states, timeouts, command };
}

describe('任务板服务：归档的件照样翻得到、查得到、算进统计', () => {
  it('装好 30 秒后挪第一批；翻已结束页、按编号查、总数和统计都把归档的件算上', () => {
    const h = harness();
    try {
      const old1 = publish(h.service, 'old1');
      const old2 = publish(h.service, 'old2');
      publish(h.service, 'open');
      cancel(h.service, old1);
      cancel(h.service, old2);

      const server = startServer(h.store);
      const statsBefore = server.states.at(-1)!.state.reports.stats.byType;
      expect(server.states.at(-1)!.state.center.finishedTotal).toBe(2);

      const first = server.timeouts.find((entry) => entry.delay === 30_000);
      expect(first).toBeDefined();
      first!.run();
      expect(h.store.archiveStamp().count).toBe(2);
      // 挪完了：下一次隔半小时再看。
      expect(server.timeouts.at(-1)!.delay).toBe(30 * 60 * 1000);

      const page = server.command('finishedPage', { page: 1, pageSize: 10 })['page'] as {
        total: number;
        tasks: TaskView[];
      };
      expect(page.total).toBe(2);
      expect(page.tasks.map((task) => task.id).sort()).toEqual([old1, old2].sort());
      expect(server.states.at(-1)!.state.center.finishedTotal).toBe(2);

      const found = server.command('lookup', { taskIds: [old1] });
      expect((found['tasks'] as TaskView[]).map((task) => task.title)).toEqual(['old1']);
      expect(found['finishedTotal']).toBe(2);

      const listed = server.command('lookup', {});
      expect(listed['total']).toBe(3);

      expect(server.states.at(-1)!.state.reports.stats.byType).toEqual(statsBefore);

      const report = server.command('report', { kind: 'handoff' });
      expect(String(report['report'])).toContain('old1');
    } finally {
      h.db.close();
    }
  });
});

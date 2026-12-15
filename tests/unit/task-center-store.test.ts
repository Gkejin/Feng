import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createTaskCenterStore, openStore } from '../../packages/store/src/index';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const dirs: string[] = [];

afterEach(() => {
  // 测试自己建的临时库，跑完当场删。
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'task-center-store-'));
  dirs.push(dir);
  return join(dir, 'center.db');
}

describe('任务中心存档', () => {
  it('任务按编号覆盖写、meta 一行，关库重开都还在，先后不变', () => {
    const path = tempDb();
    const first = openStore(path, migrationsDir);
    try {
      const store = createTaskCenterStore(first);
      expect(store.load()).toEqual({ meta: null, tasks: [], skipped: [], taskRevs: {} });
      // 存档不管任务长什么样，整份原样存；这里多带一个标题看它存没存全。
      const created = [
        { id: 't1', updatedAt: 1, title: '甲' },
        { id: 't2', updatedAt: 2, title: '乙' },
      ];
      store.save(created, { seq: 2, paused: false });
      const changed = [{ id: 't1', updatedAt: 3, title: '甲改' }];
      store.save(changed, { seq: 2, paused: true });
    } finally {
      first.close();
    }
    const second = openStore(path, migrationsDir);
    try {
      expect(createTaskCenterStore(second).load()).toEqual({
        meta: { seq: 2, paused: true },
        tasks: [
          { id: 't1', updatedAt: 3, title: '甲改' },
          { id: 't2', updatedAt: 2, title: '乙' },
        ],
        skipped: [],
        // t1 写了两次，rev 走到 2；t2 只写过一次，还是 1；meta 也是两次，到 2。
        taskRevs: { t1: 2, t2: 1 },
        metaRev: 2,
      });
    } finally {
      second.close();
    }
  });

  it('任务、meta 和事件一个事务写；某一行坏了只跳过它、报出编号，别的照读', () => {
    const opened = openStore(tempDb(), migrationsDir);
    try {
      const store = createTaskCenterStore(opened);
      store.save([{ id: 't1', updatedAt: 1 }], { seq: 1 }, [
        { taskId: 't1', at: 1, actor: '调度', kind: 'published', text: '发布' },
      ]);
      expect(store.recentEvents(10).map((item) => item.kind)).toEqual(['published']);
      store.save([{ id: 't2', updatedAt: 2 }], { seq: 2 });
      opened.db.prepare("UPDATE task_center_tasks SET data = '{坏' WHERE id = 't1'").run();
      expect(store.load()).toEqual({
        meta: { seq: 2 },
        tasks: [{ id: 't2', updatedAt: 2 }],
        skipped: ['t1'],
        taskRevs: { t2: 1 },
        metaRev: 2,
      });
    } finally {
      opened.close();
    }
  });

  it('解析得出但不是这一行那件任务的也跳过；记暂停那一行坏了要报出来', () => {
    const opened = openStore(tempDb(), migrationsDir);
    try {
      const store = createTaskCenterStore(opened);
      store.save(
        [
          { id: 't1', updatedAt: 1 },
          { id: 't2', updatedAt: 2 },
        ],
        { seq: 2, paused: true },
      );
      opened.db.prepare("UPDATE task_center_tasks SET data = '[]' WHERE id = 't1'").run();
      opened.db.prepare("UPDATE task_center_meta SET data = '{坏'").run();
      expect(store.load()).toEqual({
        meta: null,
        tasks: [{ id: 't2', updatedAt: 2 }],
        skipped: ['t1'],
        metaBroken: true,
        taskRevs: { t2: 1 },
      });
    } finally {
      opened.close();
    }
  });

  it('事件按先后记，能只看一件的最近几条', () => {
    const opened = openStore(tempDb(), migrationsDir);
    try {
      const store = createTaskCenterStore(opened);
      store.appendEvents([
        { taskId: 't1', at: 1, actor: '调度', kind: 'published', text: '发布' },
        { taskId: 't2', at: 2, actor: '调度', kind: 'published', text: '发布' },
        { taskId: 't1', at: 3, actor: 'feng（派活）', kind: 'claimed', text: 'feng 领走' },
      ]);
      expect(store.recentEvents(10).map((item) => item.kind)).toEqual([
        'published',
        'published',
        'claimed',
      ]);
      expect(store.recentEvents(1, 't1')).toEqual([
        { seq: 3, taskId: 't1', at: 3, actor: 'feng（派活）', kind: 'claimed', text: 'feng 领走' },
      ]);
    } finally {
      opened.close();
    }
  });

  it('非法状态的任务经服务载入后记进 storeProblem，原样保留', () => {
    const opened = openStore(tempDb(), migrationsDir);
    try {
      const store = createTaskCenterStore(opened);
      store.save([{ id: 't1', updatedAt: 1, title: '坏状态', status: 'blocked' }], { seq: 1 });
      const service = createCenterService({ store, now: () => 2 });
      expect(service.view().storeProblem).toContain('t1');
      expect(service.view().tasks.find((task) => task.id === 't1')?.status).toBe('blocked');
    } finally {
      opened.close();
    }
  });

  it('sweep 把没领取记录的进行中任务回收并落盘', () => {
    const opened = openStore(tempDb(), migrationsDir);
    try {
      const store = createTaskCenterStore(opened);
      // 库里直写一件「进行中但没领取记录」的老数据，重读建服务时不崩。
      store.save([{ id: 't1', updatedAt: 1, title: '孤儿', status: 'claimed', claim: null }], {
        seq: 1,
      });
      const service = createCenterService({ store, now: () => 2 });
      expect(service.view().tasks.find((task) => task.id === 't1')?.status).toBe('claimed');
      const result = service.sweep();
      expect(result.ok).toBe(true);
      expect(result.changed).toEqual(['t1']);
      // 落盘了：重读库里和界面上都是无响应、没领取记录。
      const loaded = store.load();
      expect(loaded.tasks).toHaveLength(1);
      expect(loaded.tasks[0]).toMatchObject({ id: 't1', status: 'lost', claim: null });
      expect(service.view().tasks.find((task) => task.id === 't1')?.status).toBe('lost');
    } finally {
      opened.close();
    }
  });
});

describe('乐观锁 rev 与取号', () => {
  it('两个连接按同一旧 rev 写同一件：后写的回冲突、整批回滚，库里是先写的', () => {
    const path = tempDb();
    const a = openStore(path, migrationsDir);
    const b = openStore(path, migrationsDir);
    try {
      const sa = createTaskCenterStore(a);
      sa.save([{ id: 't1', updatedAt: 1, title: '原始' }], { seq: 1 });
      const sb = createTaskCenterStore(b);
      // 两个连接读到同一旧 rev。
      const la = sa.load();
      const lb = sb.load();
      expect(la.taskRevs['t1']).toBe(1);
      expect(lb.taskRevs['t1']).toBe(1);

      // 先到的按旧 rev=1 写进去，rev 走到 2。
      const first = sa.save(
        [{ id: 't1', updatedAt: 2, title: 'A 改' }],
        { seq: 1 },
        [],
        undefined,
        { tasks: { t1: la.taskRevs['t1']! } },
      );
      expect(first).toMatchObject({ ok: true });

      // 后到的还拿着旧 rev=1：撞车，整批回滚，回冲突编号。
      const second = sb.save(
        [{ id: 't1', updatedAt: 2, title: 'B 改' }],
        { seq: 1 },
        [],
        undefined,
        { tasks: { t1: lb.taskRevs['t1']! } },
      );
      expect(second).toEqual({ ok: false, conflicts: ['t1'] });

      // 库里是先写的那份，B 的没写进去。
      const after = sa.load();
      expect(after.tasks).toEqual([{ id: 't1', updatedAt: 2, title: 'A 改' }]);
      expect(after.taskRevs['t1']).toBe(2);
    } finally {
      a.close();
      b.close();
    }
  });

  it('meta 按旧 rev 条件写：后写的回冲突，库里是先写的', () => {
    const path = tempDb();
    const a = openStore(path, migrationsDir);
    const b = openStore(path, migrationsDir);
    try {
      const sa = createTaskCenterStore(a);
      sa.save([], { seq: 1, paused: false });
      const sb = createTaskCenterStore(b);
      const la = sa.load();
      const lb = sb.load();
      expect(la.metaRev).toBe(1);
      expect(lb.metaRev).toBe(1);

      const first = sa.save([], { seq: 1, paused: true }, [], undefined, { meta: la.metaRev! });
      expect(first).toMatchObject({ ok: true });

      // 后到的拿着旧 meta rev=1 写，撞车。
      const second = sb.save([], { seq: 1, paused: false }, [], undefined, { meta: lb.metaRev! });
      expect(second).toEqual({ ok: false, conflicts: ['meta'] });

      const after = sa.load();
      expect(after.meta).toEqual({ seq: 1, paused: true });
      expect(after.metaRev).toBe(2);
    } finally {
      a.close();
      b.close();
    }
  });

  it('两个连接交替取号不重复', () => {
    const path = tempDb();
    const a = openStore(path, migrationsDir);
    const b = openStore(path, migrationsDir);
    try {
      const sa = createTaskCenterStore(a);
      const sb = createTaskCenterStore(b);
      const seen: number[] = [];
      for (let index = 0; index < 6; index += 1) {
        seen.push(index % 2 === 0 ? sa.allocateSeq() : sb.allocateSeq());
      }
      expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
      expect(new Set(seen).size).toBe(6);
    } finally {
      a.close();
      b.close();
    }
  });

  it('老库升上来每行 rev=1', () => {
    const path = tempDb();
    // 造一份 019 之前的库：任务表、meta 表没有 rev 列，版本停在 18。
    const raw = new DatabaseSync(path);
    raw.exec(`
      CREATE TABLE task_center_tasks (
        id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE task_center_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, at INTEGER NOT NULL,
        actor TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL
      ) STRICT;
      CREATE TABLE task_center_meta (slot INTEGER PRIMARY KEY CHECK (slot = 1), data TEXT NOT NULL) STRICT;
      CREATE TABLE task_center_applied (request_id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL) STRICT;
      -- 真库在 004、010、016 就有这几张表，022 要给它们补按会话、按小组删的索引：这里只造用得到的列。
      CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, group_id TEXT NOT NULL) STRICT;
      CREATE TABLE approvals (id TEXT PRIMARY KEY, session_id TEXT NOT NULL DEFAULT '') STRICT;
      CREATE TABLE approval_plans (id TEXT PRIMARY KEY, session_id TEXT NOT NULL) STRICT;
      CREATE TABLE schedules (id TEXT PRIMARY KEY, session_id TEXT) STRICT;
    `);
    raw
      .prepare('INSERT INTO task_center_tasks (id, data, updated_at) VALUES (?, ?, ?)')
      .run('t1', JSON.stringify({ id: 't1', updatedAt: 1 }), 1);
    raw
      .prepare('INSERT INTO task_center_meta (slot, data) VALUES (1, ?)')
      .run(JSON.stringify({ seq: 1 }));
    raw.exec('PRAGMA user_version = 18');
    raw.close();

    // 开库时跑 019，老行 rev 补 1。
    const opened = openStore(path, migrationsDir);
    try {
      const loaded = createTaskCenterStore(opened).load();
      expect(loaded.tasks).toEqual([{ id: 't1', updatedAt: 1 }]);
      expect(loaded.taskRevs).toEqual({ t1: 1 });
      expect(loaded.meta).toEqual({ seq: 1 });
      expect(loaded.metaRev).toBe(1);
    } finally {
      opened.close();
    }
  });
});

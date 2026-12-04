import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
      expect(store.load()).toEqual({ meta: null, tasks: [], skipped: [] });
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

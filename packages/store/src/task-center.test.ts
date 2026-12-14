import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore, type Store } from './db';
import { createTaskCenterStore, type TaskCenterAppliedStore } from './task-center';

const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url));
const temporaryDirs: string[] = [];

function tempStore(): Store {
  const dir = mkdtempSync(join(tmpdir(), 'task-center-test-'));
  temporaryDirs.push(dir);
  return openStore(join(dir, 'settings.db'), migrationsDir);
}

function appliedRows(store: Store): { request_id: string; applied_at: number }[] {
  return store.db
    .prepare('SELECT request_id, applied_at FROM task_center_applied ORDER BY request_id')
    .all() as { request_id: string; applied_at: number }[];
}

function centerOf(store: Store): TaskCenterAppliedStore {
  return createTaskCenterStore(store);
}

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('任务中心已应用台账', () => {
  it('记过之后就是已应用，另一份存档读到同样的结论', () => {
    const store = tempStore();
    try {
      const center = centerOf(store);
      expect(center.isApplied('req-1')).toBe(false);

      center.markApplied('req-1');

      expect(center.isApplied('req-1')).toBe(true);
      expect(center.isApplied('req-2')).toBe(false);
      const rows = appliedRows(store);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.request_id).toBe('req-1');
      expect(typeof rows[0]?.applied_at).toBe('number');
    } finally {
      store.close();
    }
  });

  it('save 带请求编号：任务和台账一起写进去', () => {
    const store = tempStore();
    try {
      const center = centerOf(store);
      center.save([{ id: 'task-1', updatedAt: 5 }], { seq: 1 }, [], 'req-save');

      expect(center.isApplied('req-save')).toBe(true);
      const loaded = center.load();
      expect(loaded.tasks).toEqual([{ id: 'task-1', updatedAt: 5 }]);
      expect(loaded.meta).toEqual({ seq: 1 });
    } finally {
      store.close();
    }
  });

  it('save 不带请求编号时不动台账', () => {
    const store = tempStore();
    try {
      const center = centerOf(store);
      center.save([{ id: 'task-1', updatedAt: 5 }], null);
      expect(appliedRows(store)).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it('同一个请求记两遍不报错，台账仍只有一行', () => {
    const store = tempStore();
    try {
      const center = centerOf(store);
      center.markApplied('req-dup');
      const first = appliedRows(store)[0]?.applied_at;

      expect(() => center.markApplied('req-dup')).not.toThrow();

      const rows = appliedRows(store);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.applied_at).toBe(first);
      expect(center.isApplied('req-dup')).toBe(true);
    } finally {
      store.close();
    }
  });

  it('save 中途出错时任务和台账一起回滚', () => {
    const store = tempStore();
    try {
      const center = centerOf(store);
      const broken = { id: 'task-broken', updatedAt: 1n } as unknown as {
        readonly id: string;
        readonly updatedAt: number;
      };

      expect(() => center.save([broken], null, [], 'req-rollback')).toThrow();

      expect(center.isApplied('req-rollback')).toBe(false);
      expect(appliedRows(store)).toHaveLength(0);
      expect(center.load().tasks).toHaveLength(0);
    } finally {
      store.close();
    }
  });
});

describe('任务中心按件重读', () => {
  it('loadSince 只回 rev 变了的任务和完整的 taskRevs，没变的件不回', () => {
    const dir = mkdtempSync(join(tmpdir(), 'task-center-since-'));
    const store = openStore(join(dir, 'settings.db'), migrationsDir);
    try {
      const center = createTaskCenterStore(store);
      center.save(
        [
          { id: 'a', updatedAt: 1 },
          { id: 'b', updatedAt: 1 },
        ],
        { seq: 1 },
      );
      const first = center.load();
      expect(first.taskRevs).toEqual({ a: 1, b: 1 });
      center.save([{ id: 'a', updatedAt: 2, title: '改了' }], { seq: 2 });
      const since = center.loadSince(first.taskRevs);
      expect(since.idsChanged).toBe(false);
      expect(since.tasks).toEqual([{ id: 'a', updatedAt: 2, title: '改了' }]);
      expect(since.taskRevs).toEqual({ a: 2, b: 1 });
      expect(since.meta).toEqual({ seq: 2 });
      expect(center.loadSince(since.taskRevs).tasks).toEqual([]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('新增或删件时 loadSince 报 idsChanged，整份重读补上', () => {
    const dir = mkdtempSync(join(tmpdir(), 'task-center-since-'));
    const store = openStore(join(dir, 'settings.db'), migrationsDir);
    try {
      const center = createTaskCenterStore(store);
      center.save([{ id: 'a', updatedAt: 1 }], { seq: 1 });
      const first = center.load();
      center.save(
        [
          { id: 'a', updatedAt: 1 },
          { id: 'b', updatedAt: 1 },
        ],
        { seq: 2 },
      );
      const since = center.loadSince(first.taskRevs);
      expect(since.idsChanged).toBe(true);
      expect(since.tasks).toEqual([
        { id: 'a', updatedAt: 1 },
        { id: 'b', updatedAt: 1 },
      ]);
      expect(since.taskRevs).toEqual({ a: 2, b: 1 });
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('任务中心轻量戳', () => {
  it('空库戳全是 0；写一批后 meta 的 rev、行数和 rev 之和跟着变，和 save 回的戳一致', () => {
    const store = tempStore();
    try {
      const center = centerOf(store);
      expect(center.probeStamp()).toEqual({ metaRev: 0, count: 0, revSum: 0 });
      const first = center.save(
        [
          { id: 'a', updatedAt: 1 },
          { id: 'b', updatedAt: 1 },
        ],
        { seq: 2 },
      );
      expect(first).toEqual({ ok: true, stamp: { metaRev: 1, count: 2, revSum: 2 } });
      expect(center.probeStamp()).toEqual({ metaRev: 1, count: 2, revSum: 2 });
      const second = center.save([{ id: 'a', updatedAt: 2 }], { seq: 2 });
      expect(second).toEqual({ ok: true, stamp: { metaRev: 2, count: 2, revSum: 3 } });
      expect(center.probeStamp()).toEqual({ metaRev: 2, count: 2, revSum: 3 });
    } finally {
      store.close();
    }
  });

  it('外部直改一行（不写 meta、不写事件）戳也变；读不出来的坏行照样算进行数', () => {
    const store = tempStore();
    try {
      const center = centerOf(store);
      center.save([{ id: 'a', updatedAt: 1 }], { seq: 1 });
      const before = center.probeStamp();
      store.db
        .prepare("UPDATE task_center_tasks SET data = '{坏了', rev = rev + 1 WHERE id = 'a'")
        .run();
      const after = center.probeStamp();
      expect(after).toEqual({ ...before, revSum: before.revSum + 1 });
      expect(center.load().skipped).toEqual(['a']);
      expect(after.count).toBe(1);
    } finally {
      store.close();
    }
  });

  it('条件写撞车整批回滚时不回戳，库里的戳也不变', () => {
    const store = tempStore();
    try {
      const center = centerOf(store);
      center.save([{ id: 'a', updatedAt: 1 }], { seq: 1 });
      const before = center.probeStamp();
      const result = center.save([{ id: 'a', updatedAt: 2 }], { seq: 1 }, [], undefined, {
        tasks: { a: 99 },
      });
      expect(result).toEqual({ ok: false, conflicts: ['a'] });
      expect(center.probeStamp()).toEqual(before);
    } finally {
      store.close();
    }
  });
});

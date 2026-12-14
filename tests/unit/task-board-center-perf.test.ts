import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

// 数整表深拷贝：服务层只在写前备回滚时调 snapshotOf，有存档时一次都不该调。
const snapshotCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock('../../plugins/task-board/center.mjs', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const snapshotOf = real['snapshotOf'] as (center: unknown) => unknown;
  return {
    ...real,
    snapshotOf: (center: unknown) => {
      snapshotCalls.count += 1;
      return snapshotOf(center);
    },
  };
});

const { createTaskCenterStore, openStore } = await import('../../packages/store/src/index');
const { createCenterService } = await import('../../plugins/task-board/center-service.mjs');

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const dispatcher = { role: 'dispatcher' } as const;
const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const NOW = 1_700_000_000_000;

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'task-board-center-perf-'));
  tempDirs.push(dir);
  return join(dir, 'center.db');
}

function validInput(title: string) {
  return {
    title,
    goal: '把读写开销压下来',
    steps: ['第一步'],
    verify: '跑测试全过',
    writeScope: [`src/${title}.ts`],
  };
}

type RealStore = ReturnType<typeof createTaskCenterStore>;

/** 真库外面套一层：数整份 load 和按件 loadSince 调了几次，设了错 save 就抛。 */
function countingStore(real: RealStore) {
  const calls = { load: 0, loadSince: 0, save: 0 };
  let failure: Error | null = null;
  return {
    calls,
    failNext(error: Error) {
      failure = error;
    },
    load: () => {
      calls.load += 1;
      return real.load();
    },
    loadSince: (revs: Parameters<RealStore['loadSince']>[0]) => {
      calls.loadSince += 1;
      return real.loadSince(revs);
    },
    probeStamp: () => real.probeStamp(),
    recentEvents: (limit: number) => real.recentEvents(limit),
    isApplied: (requestId: string) => real.isApplied(requestId),
    save: (...args: Parameters<RealStore['save']>): ReturnType<RealStore['save']> => {
      calls.save += 1;
      if (failure !== null) {
        const error = failure;
        failure = null;
        throw error;
      }
      return real.save(...args);
    },
  };
}

interface TaskView {
  id: string;
  status: string;
  title?: string;
}
interface ServiceLike {
  view(): { tasks: TaskView[] };
  reload(force?: boolean): boolean;
  publish(actor: unknown, input: unknown): { ok: boolean; error: string; task?: { id: string } };
  edit(actor: unknown, input: unknown): { ok: boolean; error: string };
  claim(actor: unknown, input: unknown): { ok: boolean; error: string };
  heartbeat(actor: unknown, input: unknown): { ok: boolean; error: string };
}

function harness() {
  const db = openStore(tempDb(), migrationsDir);
  const real = createTaskCenterStore(db);
  const store = countingStore(real);
  // 时钟钉死：外部直改要立刻可见，靠的是轻量戳，不是等 10 秒兜底。
  const service = createCenterService({ store, now: () => NOW }) as unknown as ServiceLike;
  return { db, real, store, service };
}

function titleOf(service: ServiceLike, id: string): string {
  return String(service.view().tasks.find((task) => task.id === id)?.title ?? '');
}

describe('任务中心读写性能：写后指纹同步、轻量探测、写前不整表拷贝', () => {
  it('自己写完后再查询：戳对得上，不整份 load 也不按件重读', () => {
    const h = harness();
    try {
      const published = h.service.publish(scheduler, validInput('a'));
      expect(published.ok).toBe(true);
      const before = { ...h.store.calls };

      expect(h.service.reload()).toBe(false);
      expect(h.service.reload()).toBe(false);
      expect(h.store.calls.load).toBe(before.load);
      expect(h.store.calls.loadSince).toBe(before.loadSince);
    } finally {
      h.db.close();
    }
  });

  it('外部直改库（另一个实例写入）后下一次查询立刻可见，不等 10 秒兜底', () => {
    const h = harness();
    try {
      const published = h.service.publish(scheduler, validInput('b'));
      const taskId = published.task!.id;
      // 另一个服务实例同一个库：相当于派活直写桥、命令行在后台改了这一件。
      const other = createCenterService({
        store: createTaskCenterStore(h.db),
        now: () => NOW,
      }) as unknown as ServiceLike;
      expect(
        other.edit(scheduler, { taskId, changes: { title: '外面改过的标题' }, note: '改标题' }).ok,
      ).toBe(true);

      expect(h.service.reload()).toBe(true);
      expect(titleOf(h.service, taskId)).toBe('外面改过的标题');
    } finally {
      h.db.close();
    }
  });

  it('外部直接改任务行、不记事件：轻量戳照样看出来，不靠 10 秒兜底整份重读', () => {
    const h = harness();
    try {
      const published = h.service.publish(scheduler, validInput('f'));
      const taskId = published.task!.id;
      expect(h.service.reload()).toBe(false);
      // 只改行、不写事件：老的事件序号探测看不出来，只能等 10 秒兜底。
      h.db.db
        .prepare(
          "UPDATE task_center_tasks SET rev = rev + 1, data = json_set(data, '$.title', ?) WHERE id = ?",
        )
        .run('直改库的标题', taskId);

      expect(h.service.reload()).toBe(true);
      expect(titleOf(h.service, taskId)).toBe('直改库的标题');
    } finally {
      h.db.close();
    }
  });

  it('有存档时动作前不整表深拷贝：连发心跳 snapshotOf 一次都不调', () => {
    const h = harness();
    try {
      const published = h.service.publish(scheduler, validInput('c'));
      const taskId = published.task!.id;
      expect(h.service.claim(dispatcher, { memberId: 'feng', sessionId: 'feng-s1' }).ok).toBe(true);
      snapshotCalls.count = 0;

      for (let i = 0; i < 5; i += 1) {
        const beat = h.service.heartbeat(dispatcher, {
          taskId,
          memberId: 'feng',
          sessionId: 'feng-s1',
          doing: `第 ${i} 步`,
        });
        expect(beat.ok).toBe(true);
      }
      expect(snapshotCalls.count).toBe(0);
    } finally {
      h.db.close();
    }
  });

  it('写盘抛错：从库重读把内存对齐回动作前，回 ok:false，库和内存一致', () => {
    const h = harness();
    try {
      const published = h.service.publish(scheduler, validInput('d'));
      const taskId = published.task!.id;
      h.store.failNext(new Error('database or disk is full'));

      const res = h.service.edit(scheduler, {
        taskId,
        changes: { title: '没写进去的标题' },
        note: '改标题',
      });

      expect(res.ok).toBe(false);
      expect(titleOf(h.service, taskId)).toBe(validInput('d').title);
      const stored = h.real.load().tasks as { id?: unknown; title?: unknown }[];
      expect(stored.find((task) => task.id === taskId)?.title).toBe(validInput('d').title);
      // 对齐后再改一次照常能写进去：行版本没乱。
      expect(
        h.service.edit(scheduler, { taskId, changes: { title: '第二次改' }, note: '再改标题' }).ok,
      ).toBe(true);
      expect(titleOf(h.service, taskId)).toBe('第二次改');
    } finally {
      h.db.close();
    }
  });

  it('纯内存模式（没有存档）照旧按快照退回', () => {
    const service = createCenterService({ now: () => NOW }) as unknown as ServiceLike;
    snapshotCalls.count = 0;
    expect(service.publish(scheduler, validInput('e')).ok).toBe(true);
    expect(snapshotCalls.count).toBeGreaterThan(0);
  });
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createTaskCenterStore, openStore } from '../../packages/store/src/index';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const dispatcher = { role: 'dispatcher' } as const;
const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const NOW = 1_700_000_000_000;

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'task-center-double-apply-'));
  tempDirs.push(dir);
  return join(dir, 'center.db');
}

type RealStore = ReturnType<typeof createTaskCenterStore>;
interface Result {
  ok: boolean;
  error: string;
  task?: { id: string };
}
interface ServiceLike {
  view(): { tasks: { id: string; status: string; moreRounds?: boolean }[] };
  publish(actor: unknown, input: unknown, requestId?: string): Result;
  claim(actor: unknown, input: unknown, requestId?: string): Result;
  submit(actor: unknown, input: unknown, requestId?: string): Result;
  accept(actor: unknown, input: unknown, requestId?: string): Result;
  edit(actor: unknown, input: unknown, requestId?: string): Result;
}

/** 真库外面套一层：按设定让下一次 save 回撞车（库不动）或抛错，其余照旧，并数 save 次数。 */
function trickyStore(real: RealStore) {
  let next: 'conflict' | 'throw' | null = null;
  let saves = 0;
  return {
    conflictNext() {
      next = 'conflict';
    },
    throwNext() {
      next = 'throw';
    },
    saves: () => saves,
    load: () => real.load(),
    loadSince: (revs: Parameters<RealStore['loadSince']>[0]) => real.loadSince(revs),
    probeStamp: () => real.probeStamp(),
    recentEvents: (limit: number) => real.recentEvents(limit),
    isApplied: (requestId: string) => real.isApplied(requestId),
    save: (...args: Parameters<RealStore['save']>): ReturnType<RealStore['save']> => {
      saves += 1;
      const mode = next;
      next = null;
      // 撞车：别处刚写过的样子，库一行没动，回 ok:false 让服务重读重跑。
      if (mode === 'conflict') return { ok: false } as ReturnType<RealStore['save']>;
      if (mode === 'throw') throw new Error('database or disk is full');
      return real.save(...args);
    },
  };
}

/** 真库里摆一个「还有下一轮」的分组：下级已通过，分组停在 open；再起一个干净的服务实例。 */
function strandedGroup() {
  const db = openStore(tempDb(), migrationsDir);
  const real = createTaskCenterStore(db);
  const setup = createCenterService({ store: real, now: () => NOW }) as unknown as ServiceLike;
  const parent = setup.publish(scheduler, { title: '收口分组', container: true, moreRounds: true });
  expect(parent.error).toBe('');
  const parentId = parent.task!.id;
  const child = setup.publish(scheduler, {
    parentId,
    title: '下级活',
    goal: '做完',
    repoPath: 'D:/仓库',
    writeScope: ['a'],
    steps: ['改 a'],
    verify: '检查 a',
  });
  expect(child.error).toBe('');
  const childId = child.task!.id;
  expect(setup.claim(dispatcher, { taskId: childId, memberId: 'feng', sessionId: 's1' }).ok).toBe(
    true,
  );
  expect(setup.submit(dispatcher, { taskId: childId, changedFiles: [] }).error).toBe('');
  expect(setup.accept(scheduler, { taskId: childId }).error).toBe('');
  const store = trickyStore(real);
  const service = createCenterService({ store, now: () => NOW }) as unknown as ServiceLike;
  return { db, real, store, service, parentId };
}

function storedOf(real: RealStore, id: string) {
  const loaded = real.load();
  const task = (loaded.tasks as { id?: unknown; status?: unknown; moreRounds?: unknown }[]).find(
    (item) => item.id === id,
  );
  return { status: task?.status, moreRounds: task?.moreRounds, rev: loaded.taskRevs?.[id] };
}

function memoryOf(service: ServiceLike, id: string) {
  return service.view().tasks.find((task) => task.id === id);
}

describe('分组收口 task_edit：一条写命令只执行一遍', () => {
  it('第一次写盘撞车：重读后在库的真状态上重跑，回成功、库和内存都收成通过、行版本只升一次', () => {
    const h = strandedGroup();
    try {
      const before = storedOf(h.real, h.parentId);
      expect(before.status).toBe('open');
      h.store.conflictNext();

      const result = h.service.edit(
        scheduler,
        { taskId: h.parentId, changes: { moreRounds: false }, note: '最后一轮做完了' },
        'r-close',
      );

      expect(result.error).toBe('');
      expect(result.ok).toBe(true);
      // 撞一次、重跑一次：一共两次 save，真写进去的只有第二次。
      expect(h.store.saves()).toBe(2);
      const after = storedOf(h.real, h.parentId);
      expect(after.status).toBe('accepted');
      expect(after.moreRounds).toBe(false);
      expect(after.rev).toBe((before.rev ?? 0) + 1);
      expect(memoryOf(h.service, h.parentId)).toMatchObject({
        status: 'accepted',
        moreRounds: false,
      });
    } finally {
      h.db.close();
    }
  });

  it('写盘抛错：回 ok:false，内存退回 open，库也还是 open，再试一次照常收口', () => {
    const h = strandedGroup();
    try {
      h.store.throwNext();
      const failed = h.service.edit(scheduler, {
        taskId: h.parentId,
        changes: { moreRounds: false },
        note: '最后一轮做完了',
      });

      expect(failed.ok).toBe(false);
      expect(memoryOf(h.service, h.parentId)).toMatchObject({ status: 'open', moreRounds: true });
      expect(storedOf(h.real, h.parentId).status).toBe('open');

      const retried = h.service.edit(scheduler, {
        taskId: h.parentId,
        changes: { moreRounds: false },
        note: '最后一轮做完了',
      });
      expect(retried.error).toBe('');
      expect(storedOf(h.real, h.parentId).status).toBe('accepted');
      expect(memoryOf(h.service, h.parentId)?.status).toBe('accepted');
    } finally {
      h.db.close();
    }
  });
});

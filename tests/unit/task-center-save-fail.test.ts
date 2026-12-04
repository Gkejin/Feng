import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createTaskCenterStore,
  openStore,
  STORE_HALTED_CODE,
} from '../../packages/store/src/index';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const serverUrl = new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href;
const { default: apply } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
};

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'task-center-save-fail-'));
  tempDirs.push(dir);
  return join(dir, 'center.db');
}

function validInput(title: string) {
  return {
    title,
    goal: '把写盘失败兜住',
    steps: ['第一步'],
    verify: '跑测试全过',
    writeScope: ['src/a.ts'],
  };
}

type RealStore = ReturnType<typeof createTaskCenterStore>;

/** 服务层单测只用到这几个成员：startBySelf 不在 d.mts 的 CenterService 里，这里补上类型。 */
interface ViewLike {
  tasks: { id: string; status: string }[];
  events: unknown[];
}
interface ServiceLike {
  view(): ViewLike;
  publish(
    actor: unknown,
    input: unknown,
    requestId?: string,
  ): { ok: boolean; error: string; task?: { id: string } };
  startBySelf(actor: unknown, input: unknown, requestId?: string): { ok: boolean; error: string };
}

/** 真库外面套一层：设了错 save 就抛（按盘满/只读/停写守卫拒写的样子），别的照旧。 */
function flakyStore(real: RealStore) {
  let failure: Error | null = null;
  return {
    heal() {
      failure = null;
    },
    load: () => real.load(),
    recentEvents: (limit: number) => real.recentEvents(limit),
    isApplied: (requestId: string) => real.isApplied(requestId),
    save: (...args: Parameters<RealStore['save']>): ReturnType<RealStore['save']> => {
      if (failure !== null) throw failure;
      return real.save(...args);
    },
    failNext(error: Error) {
      failure = error;
    },
  };
}

/** 盘满一类的写盘错：带 errcode，和 node:sqlite 抛出来的形状一样。 */
function diskFullError(): Error {
  return Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL', errcode: 13 });
}

/** 停写守卫拒写时抛出来的那样：带 store-halted 码和一句中文。 */
function haltedError(): Error {
  return Object.assign(
    new Error('数据盘读写出错，已经停下写入，等盘回来再接着写（SQLITE_IOERR_WRITE）'),
    { code: STORE_HALTED_CODE },
  );
}

function statusOf(tasks: readonly { id?: unknown; status?: unknown }[], id: string): string {
  const task = tasks.find((item) => item.id === id);
  return task === undefined ? '' : String(task.status);
}

/** 真库 + 会抛错的 save + 一个服务实例，先发一件干净的任务当垫底。 */
function serviceHarness() {
  const db = openStore(tempDb(), migrationsDir);
  const real = createTaskCenterStore(db);
  const store = flakyStore(real);
  const service = createCenterService({ store }) as unknown as ServiceLike;
  const published = service.publish(scheduler, validInput('写不进库也要退回去的活'));
  if (!published.ok || published.task === undefined) {
    throw new Error(`垫底任务没发出来：${published.error}`);
  }
  return { db, real, store, service, taskId: published.task.id };
}

describe('任务中心写盘失败：内存退回动作前，回 ok:false', () => {
  it('盘满 save 抛错时动作回 ok:false，内存任务没变，再读状态和库一致', () => {
    const h = serviceHarness();
    try {
      const before = h.service.view();
      expect(statusOf(before.tasks, h.taskId)).toBe('open');
      h.store.failNext(diskFullError());

      const res = h.service.startBySelf(scheduler, { taskId: h.taskId, who: '主助手' }, 'r-full');

      expect(res.ok).toBe(false);
      expect(res.error).toContain('任务没存进任务库');
      expect(res.error).toContain('database or disk is full');
      // 内存没变：任务还是原来那个状态，事件也没多记一条。
      const after = h.service.view();
      expect(statusOf(after.tasks, h.taskId)).toBe('open');
      expect(after.events.length).toBe(before.events.length);
      // 库也是动作前那样：再读一遍和内存对得上。
      const stored = h.real.load().tasks as { id?: unknown; status?: unknown }[];
      expect(stored.map((task) => `${String(task.id)}:${String(task.status)}`)).toEqual(
        after.tasks.map((task) => `${task.id}:${task.status}`),
      );
    } finally {
      h.db.close();
    }
  });

  it('停写守卫拒写时同样回 ok:false，内存和库都不动', () => {
    const h = serviceHarness();
    try {
      const before = h.service.view();
      h.store.failNext(haltedError());

      const res = h.service.startBySelf(scheduler, { taskId: h.taskId, who: '主助手' });

      expect(res.ok).toBe(false);
      expect(res.error).toContain('任务没存进任务库');
      expect(res.error).toContain('已经停下写入');
      const after = h.service.view();
      expect(statusOf(after.tasks, h.taskId)).toBe('open');
      expect(after.events.length).toBe(before.events.length);
      const stored = h.real.load().tasks as { id?: unknown; status?: unknown }[];
      expect(statusOf(stored, h.taskId)).toBe('open');
    } finally {
      h.db.close();
    }
  });

  it('退回之后再写盘正常：下一次动作照常成功并落库', () => {
    const h = serviceHarness();
    try {
      h.store.failNext(diskFullError());
      expect(h.service.startBySelf(scheduler, { taskId: h.taskId, who: '主助手' }).ok).toBe(false);

      h.store.heal();
      const retried = h.service.startBySelf(
        scheduler,
        { taskId: h.taskId, who: '主助手' },
        'r-again',
      );

      expect(retried.ok).toBe(true);
      const stored = h.real.load().tasks as { id?: unknown; status?: unknown }[];
      expect(statusOf(stored, h.taskId)).toBe('claimed');
      expect(statusOf(h.service.view().tasks, h.taskId)).toBe('claimed');
    } finally {
      h.db.close();
    }
  });
});

interface StatePayload {
  type: string;
  state: {
    center: {
      tasks: { id?: unknown; status?: unknown }[];
      lastResult: Record<string, unknown>;
    };
  };
}
type Handler = (payload: unknown) => void;

/** 插件整份起起来：真库 + 会抛错的 save，命令照界面/命令行发法发。 */
function pluginHarness() {
  const db = openStore(tempDb(), migrationsDir);
  const real = createTaskCenterStore(db);
  const store = flakyStore(real);
  const states: StatePayload[] = [];
  let handler: Handler = () => undefined;
  let stopEffect: (() => void) | undefined;
  const ctx = {
    on(event: string, listener: Handler) {
      if (event === 'task-board/command') handler = listener;
      return () => undefined;
    },
    emit(event: string, payload: Record<string, unknown>) {
      if (event === 'task-board/state') states.push(payload as unknown as StatePayload);
    },
    effect(fn: () => (() => void) | void) {
      stopEffect = fn() ?? undefined;
    },
    fs: () => {
      throw new Error('这条用例不写日记');
    },
    'settings:service': { all: () => ({ values: {} }) },
    'task-center:store': store,
  };
  const timer = {
    setInterval() {
      return { dispose: () => undefined };
    },
    setTimeout() {
      return { dispose: () => undefined };
    },
  };
  void apply(ctx, { timer });
  return {
    db,
    real,
    store,
    states,
    handler: (payload: unknown) => handler(payload),
    stop: () => stopEffect?.(),
  };
}

describe('插件把写盘失败变成 ok:false 回执，并照发一次状态', () => {
  it('save 抛盘满：命令不往外冒异常，状态里 lastResult 是 ok:false，内存和库都还是动作前', () => {
    const h = pluginHarness();
    try {
      h.handler({
        op: 'center',
        action: 'publish',
        requestId: 'r-seed',
        actor: scheduler,
        input: validInput('写不进库的那件'),
      });
      const seed = h.states.at(-1)?.state.center.lastResult;
      expect(seed?.['ok']).toBe(true);
      const taskId = String((seed?.['task'] as { id?: unknown } | undefined)?.id);
      expect(taskId).not.toBe('');

      const statesBefore = h.states.length;
      h.store.failNext(diskFullError());

      expect(() =>
        h.handler({
          op: 'center',
          action: 'startBySelf',
          requestId: 'r-fail',
          actor: scheduler,
          input: { taskId, who: '主助手' },
        }),
      ).not.toThrow();

      // 照发一次状态，且只有一次。
      expect(h.states.length).toBe(statesBefore + 1);
      const center = h.states.at(-1)!.state.center;
      expect(center.lastResult).toMatchObject({
        requestId: 'r-fail',
        action: 'startBySelf',
        ok: false,
      });
      expect(String(center.lastResult['error'])).toContain('任务没存进任务库');
      // 内存里这件还是动作前的样子，库里也对得上。
      expect(statusOf(center.tasks, taskId)).toBe('open');
      const stored = h.real.load().tasks as { id?: unknown; status?: unknown }[];
      expect(statusOf(stored, taskId)).toBe('open');
    } finally {
      h.stop();
      h.db.close();
    }
  });

  it('停写守卫拒写：插件回 ok:false 的中文原因，库没被改', () => {
    const h = pluginHarness();
    try {
      h.handler({
        op: 'center',
        action: 'publish',
        requestId: 'r-seed-2',
        actor: scheduler,
        input: validInput('停写时不动的活'),
      });
      const seed = h.states.at(-1)?.state.center.lastResult;
      const taskId = String((seed?.['task'] as { id?: unknown } | undefined)?.id);
      expect(taskId).not.toBe('');
      h.store.failNext(haltedError());

      expect(() =>
        h.handler({
          op: 'center',
          action: 'startBySelf',
          requestId: 'r-halted',
          actor: scheduler,
          input: { taskId, who: '主助手' },
        }),
      ).not.toThrow();

      const center = h.states.at(-1)!.state.center;
      expect(center.lastResult).toMatchObject({ requestId: 'r-halted', ok: false });
      expect(String(center.lastResult['error'])).toContain('已经停下写入');
      expect(statusOf(center.tasks, taskId)).toBe('open');
      const stored = h.real.load().tasks as { id?: unknown; status?: unknown }[];
      expect(statusOf(stored, taskId)).toBe('open');
    } finally {
      h.stop();
      h.db.close();
    }
  });
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTaskCenterStore, openStore } from '../../packages/store/src/index';
import {
  createCenter,
  publish,
  SELF_LEASE_MS,
  WATCH_ALERT_REPEAT_MS,
} from '../../plugins/task-board/center.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
import type { Actor, ActionResult } from '../../plugins/task-board/center.mjs';
import type { CenterService } from '../../plugins/task-board/center-service.mjs';

interface StatePayload {
  type: string;
  pluginId: string;
  state: {
    center: {
      tasks: Record<string, unknown>[];
      lastResult: Record<string, unknown>;
    };
  };
}
type Handler = (payload: unknown) => void;

const serverUrl = new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href;
const { default: apply } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
};

// 真动静那个常量还没写进 center.d.mts：按仓库里已有的写法收窄一次类型，运行时用的就是真值。
const { REAL_ACTIVITY_LOST_MS } =
  (await import('../../plugins/task-board/center.mjs')) as unknown as {
    REAL_ACTIVITY_LOST_MS: number;
  };

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;

interface FakeTimer {
  ms: number;
  fire: () => void;
  fired: boolean;
  disposed: boolean;
  dispose: () => void;
}

interface Harness {
  handler: Handler;
  states: StatePayload[];
  loadCount: () => number;
  writeTaskToStore: (task: Record<string, unknown>) => void;
  /** 现在挂着的看门狗；没挂就是 undefined。日记那个 5 秒的定时器不算。 */
  watchdog: () => FakeTimer | undefined;
  fireWatch: () => void;
  intervals: FakeTimer[];
  timeouts: FakeTimer[];
  stop: () => void;
}

/** 假 ctx / resources 起插件：存档是空的可变数组，测试能绕过服务直接往库里写。 */
function setup(): Harness {
  const states: StatePayload[] = [];
  let handler: Handler = () => undefined;
  const tasks: Record<string, unknown>[] = [];
  let loads = 0;
  const intervals: FakeTimer[] = [];
  const timeouts: FakeTimer[] = [];
  let stopEffect: (() => void) | undefined;
  const store = {
    load() {
      loads += 1;
      // 真 store 每次 load 都新建数组，reload 前后比指纹靠「新数组」和「旧数组」区分；
      // 这里也照做，不能把同一个数组引用交出去（否则写进去后 reload 前后看到的是一份）。
      return { meta: null, tasks: [...tasks], skipped: [] };
    },
    recentEvents: () => [],
    save: () => undefined,
  };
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
    fs: vi.fn(),
    'settings:service': { all: () => ({ values: {} }) },
    'task-center:store': store,
  };
  /** 记下一个假定时器：调用方手动到点，dispose 以后就不再算挂着。 */
  function fakeTimer(callback: () => void, ms: number, list: FakeTimer[]): FakeTimer {
    const timer: FakeTimer = {
      ms,
      fire: () => {
        timer.fired = true;
        callback();
      },
      fired: false,
      disposed: false,
      dispose: () => {
        timer.disposed = true;
      },
    };
    list.push(timer);
    return timer;
  }
  const resources = {
    timer: {
      setInterval(callback: () => void, ms: number) {
        return fakeTimer(callback, ms, intervals);
      },
      setTimeout(callback: () => void, ms: number) {
        return fakeTimer(callback, ms, timeouts);
      },
    },
  };
  void apply(ctx, resources);
  const watchdog = () =>
    timeouts.filter((timer) => timer.ms !== 5_000 && !timer.disposed && !timer.fired).at(-1);
  return {
    handler: (payload) => handler(payload),
    states,
    loadCount: () => loads,
    writeTaskToStore: (task) => {
      tasks.push(task);
    },
    watchdog,
    fireWatch: () => watchdog()?.fire(),
    intervals,
    timeouts,
    stop: () => stopEffect?.(),
  };
}

describe('风命令行开工：内存里找不到任务时先重读库', () => {
  it('直写桥在后台写进库的新任务，startBySelf 找得到并开工，且只重读一次', () => {
    const h = setup();
    // 先用状态机造一件有效任务，再绕过服务直接写进库（模拟直写桥在后台写入）。
    const seed = createCenter();
    const published = publish(
      seed,
      scheduler,
      {
        title: '后台写进库的新活',
        goal: '把甲修好',
        steps: ['第一步'],
        verify: '跑测试全过',
        writeScope: ['src/a.ts'],
      },
      Date.now(),
    );
    expect(published.error).toBe('');
    const task = published.task!;
    h.writeTaskToStore(task as unknown as Record<string, unknown>);
    expect(h.states.at(-1)?.state.center.tasks.some((t) => t['id'] === task.id)).toBe(false);
    const loadsBefore = h.loadCount();

    // 发开工命令：这件不在内存里，服务要先重读库才找得到。
    h.handler({
      op: 'center',
      action: 'startBySelf',
      requestId: 'r-start',
      actor: scheduler,
      input: { taskId: task.id, who: '主助手' },
    });

    const state = h.states.at(-1)!.state;
    expect(state.center.lastResult).toMatchObject({
      requestId: 'r-start',
      action: 'startBySelf',
      ok: true,
      error: '',
    });
    expect(state.center.tasks.find((t) => t['id'] === task.id)?.['status']).toBe('claimed');
    expect(h.loadCount()).toBe(loadsBefore + 1);
  });
});

describe('任务中心：事件驱动看门狗，空闲零轮询', () => {
  function publishedTask(title = '直写进库的活'): Record<string, unknown> {
    const seed = createCenter();
    const published = publish(
      seed,
      scheduler,
      {
        title,
        goal: '把乙修好',
        steps: ['第一步'],
        verify: '跑测试全过',
        writeScope: ['src/b.ts'],
      },
      Date.now(),
    );
    expect(published.error).toBe('');
    return published.task as unknown as Record<string, unknown>;
  }

  /** 造一件领了活、心跳刚报过、真动静停在 5 分钟前的件：看门狗一到点就该写预警，不擅自判失联。 */
  function claimedTask(): Record<string, unknown> {
    const task = publishedTask('领了没人干的活');
    const now = Date.now();
    return {
      ...task,
      status: 'claimed',
      claim: {
        memberId: 'feng',
        sessionId: 's1',
        claimEpoch: 1,
        version: task['version'],
        claimedAt: now - 6 * 60_000,
        leaseUntil: now + 30 * 60_000,
        heartbeatAt: now,
        lastRealAt: now - REAL_ACTIVITY_LOST_MS - 1_000,
      },
    };
  }

  it('空闲时一个周期定时器都不挂：没有 10 秒重读、没有 60 秒扫描', () => {
    const h = setup();
    // 只剩日记那个按小时的定时器，中心这一截空闲时不挂任何轮询。
    expect(h.intervals.map((timer) => timer.ms)).toEqual([60 * 60 * 1000]);
    expect(h.watchdog()).toBeUndefined();
    expect(h.timeouts.filter((timer) => timer.ms !== 5_000)).toEqual([]);
  });

  it('有 claim 时只挂一个看门狗；到点重读库、写 watchAlert 预警并按顺延重挂，真退出失联后才清掉', () => {
    const h = setup();
    const task = claimedTask();
    h.writeTaskToStore(task);
    // 领活以后重新发一次状态（派活发命令就是这么来的）：看门狗按最近的真动静挂上。
    h.handler({ op: 'state', requestId: 'r-state' });
    const watch = h.watchdog();
    expect(watch).toBeDefined();
    expect(h.timeouts.filter((timer) => timer.ms !== 5_000)).toHaveLength(1);
    // 真动静已经过了 5 分钟：一挂上就该报警，延迟是 0。
    expect(watch?.ms).toBe(0);

    const before = h.states.length;
    h.fireWatch();

    const after = h.states.at(-1)!.state;
    expect(h.states.length).toBeGreaterThan(before);
    expect(after.center.tasks.find((item) => item['status'] === 'lost')).toBeUndefined();
    const alerted = after.center.tasks.find((item) => item['id'] === task['id']);
    expect(alerted?.['status']).toBe('claimed');
    expect(
      (alerted?.['claim'] as Record<string, unknown> | undefined)?.['watchAlert'],
    ).toMatchObject({
      kind: 'no_real_activity',
      reason: 'real_activity_quiet',
      repeatCount: 1,
    });
    // 报完警还在做：按顺延窗口重挂看门狗，不在顺延期里空转。
    const snoozed = h.watchdog();
    expect(snoozed).toBeDefined();
    expect(snoozed?.ms).toBeGreaterThan(0);
    expect(snoozed?.ms).toBeLessThanOrEqual(WATCH_ALERT_REPEAT_MS);

    // 真实进程退出标失联后队列里没待看管的活了：看门狗当场清掉，不留下一个空转的。
    h.handler({
      op: 'center',
      action: 'processExited',
      requestId: 'r-exit',
      actor: { role: 'dispatcher' },
      input: { taskId: task['id'], reason: '会话进程退出' },
    });
    const afterExit = h.states.at(-1)!.state;
    expect(afterExit.center.tasks.find((item) => item['id'] === task['id'])?.['status']).toBe(
      'lost',
    );
    expect(h.watchdog()).toBeUndefined();
  });

  it('看门狗到点先重读库：外部直写进来的新任务跟着发出去', () => {
    const h = setup();
    h.writeTaskToStore(claimedTask());
    h.handler({ op: 'state', requestId: 'r-state' });
    const fresh = publishedTask('别人直写进来的活');
    h.writeTaskToStore(fresh);
    const seen = () =>
      h.states.at(-1)?.state.center.tasks.some((item) => item['title'] === '别人直写进来的活');
    expect(seen()).toBe(false);

    h.fireWatch();

    expect(seen()).toBe(true);
  });

  it('插件关掉后看门狗释放，不再到点扫库', () => {
    const h = setup();
    h.writeTaskToStore(claimedTask());
    h.handler({ op: 'state', requestId: 'r-state' });
    const watch = h.watchdog();
    expect(watch).toBeDefined();

    h.stop();

    expect(watch?.disposed).toBe(true);
    const statesBefore = h.states.length;
    const loadsBefore = h.loadCount();
    h.fireWatch();
    expect(h.states.length).toBe(statesBefore);
    expect(h.loadCount()).toBe(loadsBefore);
  });
});

// 两个服务实例开同一份库：写冲突时重读重算，暂停/编号/状态都不被旧内存冲掉。
const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'task-center-reload-'));
  tempDirs.push(dir);
  return join(dir, 'center.db');
}
function validInput(title: string) {
  return {
    title,
    goal: '把事做好',
    steps: ['第一步'],
    verify: '跑测试全过',
    writeScope: ['src/a.ts'],
  };
}
function taskIdOf(task: unknown): string {
  if (typeof task === 'object' && task !== null && 'id' in task && typeof task.id === 'string') {
    return task.id;
  }
  throw new Error('存档里的任务没有编号');
}
function resultTask(result: ActionResult): { id: string } {
  if (result.task === undefined) throw new Error(result.error || '服务没返回任务');
  return result.task;
}
/** 测试替身接口：沿用服务层声明，只补 d.mts 没写的 reload 和 publish 的 requestId。 */
interface ServiceLike extends CenterService {
  reload(): boolean;
  publish(actor: Actor, input: unknown, requestId?: string): ActionResult;
}

/** 运行时服务比声明多这两个能力；收窄到测试接口，不改行为。 */
function asServiceLike(service: CenterService): ServiceLike {
  return service;
}

/** 同一库文件上起两个独立实例；先落一行 meta，两实例都读到同一个 rev。 */
function paired() {
  const path = tempDb();
  const dbA = openStore(path, migrationsDir);
  const dbB = openStore(path, migrationsDir);
  const sa = createTaskCenterStore(dbA);
  const sb = createTaskCenterStore(dbB);
  sa.save([], { seq: 0, paused: false });
  const a = asServiceLike(createCenterService({ store: sa }));
  const b = asServiceLike(createCenterService({ store: sb }));
  return {
    a,
    b,
    sa,
    path,
    close: () => {
      dbA.close();
      dbB.close();
    },
  };
}

describe('任务中心服务层写冲突重读重算', () => {
  it('A 发布并派出后 B 做动作，派出记号不被 B 的旧内存冲掉', () => {
    const p = paired();
    try {
      const sent = p.a.publish(scheduler, { ...validInput('A 派出的活'), dispatchNow: true });
      expect(sent.ok).toBe(true);
      const id = String(sent.task?.id);
      const res = p.b.publish(scheduler, validInput('B 发的活'));
      expect(res.ok).toBe(true);
      // B 重读后看见了 A 那件和它的派出记号，库里也保住了。
      expect(p.b.view().tasks.find((task) => task.id === id)?.dispatchRequested).toBe(true);
      const stored = p.sa.load().tasks.find((task) => (task as { id?: string }).id === id) as
        { dispatchRequested?: boolean } | undefined;
      expect(stored?.dispatchRequested).toBe(true);
    } finally {
      p.close();
    }
  });

  it('A、B 各发一件，编号不重', () => {
    const p = paired();
    try {
      const ra = p.a.publish(scheduler, validInput('甲的活'));
      const rb = p.b.publish(scheduler, validInput('乙的活'));
      expect(ra.ok).toBe(true);
      expect(rb.ok).toBe(true);
      expect(resultTask(ra).id).not.toBe(resultTask(rb).id);
      const ids = p.sa.load().tasks.map(taskIdOf);
      expect(ids).toEqual([resultTask(ra).id, resultTask(rb).id].sort());
    } finally {
      p.close();
    }
  });

  it('B 拿旧状态交回，被重读后按新状态判', () => {
    const p = paired();
    try {
      const pub = p.a.publish(scheduler, validInput('会被作废的活'));
      const id = resultTask(pub).id;
      p.b.reload(); // B 这时读到的是 open 的旧状态
      const viewBefore = p.b.view() as { tasks: { id: string }[] };
      expect(viewBefore.tasks.some((task) => task.id === id)).toBe(true);
      expect(p.a.cancel(scheduler, { taskId: id, reason: '不做了' }).ok).toBe(true);
      // B 内存还是 open，拿旧状态去改：应因冲突重读，按已作废的新状态判失败。
      const res = p.b.edit(scheduler, {
        taskId: id,
        note: '改标题',
        changes: { title: '新标题' },
      });
      expect(res.ok).toBe(false);
      expect(String(res.error)).toContain('不能再改');
      const stored = p.sa.load().tasks as { id: string; status: string }[];
      expect(stored.find((task) => task.id === id)?.status).toBe('cancelled');
    } finally {
      p.close();
    }
  });

  it('同一 requestId 发两次只记一次事件', () => {
    const p = paired();
    try {
      const input = validInput('只发一次的活');
      const r1 = p.a.publish(scheduler, input, 'rid-dup');
      expect(r1.ok).toBe(true);
      const r2 = p.a.publish(scheduler, input, 'rid-dup');
      expect(r2.ok).toBe(true);
      expect(resultTask(r2).id).toBe(resultTask(r1).id); // 同一实例回上次的回执
      // 换一个实例连同一库再发：查 task_center_applied 命中，不重跑。
      const dbC = openStore(p.path, migrationsDir);
      try {
        const c = asServiceLike(createCenterService({ store: createTaskCenterStore(dbC) }));
        expect(c.publish(scheduler, input, 'rid-dup').ok).toBe(true);
      } finally {
        dbC.close();
      }
      const published = p.sa
        .recentEvents(50)
        .filter((item: { kind: string }) => item.kind === 'published');
      expect(published.length).toBe(1);
    } finally {
      p.close();
    }
  });
});

describe('任务中心定时重读：库没变不重建、变了发一次且是新的', () => {
  it('库没变时 reload 不触发 onChange', () => {
    const path = tempDb();
    const db = openStore(path, migrationsDir);
    const store = createTaskCenterStore(db);
    store.save([], { seq: 0, paused: false });
    const onChange = vi.fn();
    const service = asServiceLike(createCenterService({ store, onChange }));
    try {
      // 载入后库没人动过：两次 reload 都认「没变」，不重建、不发状态。
      expect(service.reload()).toBe(false);
      expect(service.reload()).toBe(false);
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });

  it('另一个连接写过一件，reload 触发一次且内容是新的', () => {
    const p = paired();
    try {
      const pub = p.b.publish(scheduler, validInput('另一个连接发布的活'));
      expect(pub.ok).toBe(true);
      const id = String(pub.task?.id);
      // A 的内存里还没有这件；另一个连接（B）已经写进库。
      expect(p.a.view().tasks.some((task) => task.id === id)).toBe(false);
      // reload 触发一次：重建后内容是新的。
      expect(p.a.reload()).toBe(true);
      expect(p.a.view().tasks.some((task) => task.id === id)).toBe(true);
      // 库没再变：再 reload 不触发。
      expect(p.a.reload()).toBe(false);
    } finally {
      p.close();
    }
  });

  it('看门狗到点写 watchAlert 后重载：保留 claimed 与预警信息，不擅自改 lost', () => {
    const path = tempDb();
    const dbA = openStore(path, migrationsDir);
    const dbB = openStore(path, migrationsDir);
    let now = 1_000_000;
    try {
      const sa = createTaskCenterStore(dbA);
      const sb = createTaskCenterStore(dbB);
      sa.save([], { seq: 0, paused: false });
      const a = asServiceLike(createCenterService({ store: sa, now: () => now }));
      const b = asServiceLike(createCenterService({ store: sb, now: () => now }));

      const pub = a.publish(scheduler, validInput('看门狗到点预警的活'));
      expect(pub.ok).toBe(true);
      const id = resultTask(pub).id;
      expect(a.act('startBySelf', scheduler, { taskId: id, who: '主助手' }).ok).toBe(true);
      now += SELF_LEASE_MS + 1;
      expect(a.sweep().ok).toBe(true);

      expect(b.reload()).toBe(true);
      const reloaded = b.view().tasks.find((task) => task.id === id);
      expect(reloaded?.status).toBe('claimed');
      expect(reloaded?.claim?.watchAlert).toMatchObject({
        kind: 'lease_expired',
        reason: 'lease_expired',
        repeatCount: 1,
      });
    } finally {
      dbA.close();
      dbB.close();
    }
  });
});

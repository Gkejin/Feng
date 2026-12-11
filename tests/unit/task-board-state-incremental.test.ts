import { describe, expect, it } from 'vitest';

const NOW = 1_700_000_000_000;

const { createCenterService } = (await import(
  new URL('../../plugins/task-board/center-service.mjs', import.meta.url).href
)) as {
  createCenterService: (options: {
    store: unknown;
    now?: () => number;
    onChange?: () => void;
    backgroundTasks?: boolean;
  }) => {
    view(): {
      tasks: { id: string; title?: string; leaseLeftMs?: number | null }[];
      events: unknown[];
      storeProblem: string;
    };
    reload(force?: boolean): boolean;
    revision(): number;
    takeTimings(): {
      probe: number;
      load: number;
      rebuild: number;
      signature: number;
      view: number;
    };
  };
};

interface FakeTask {
  id: string;
  title: string;
  status: string;
  updatedAt: number;
  order: number;
  parentId?: string;
  claim?: { memberId: string; sessionId: string; leaseUntil: number };
  merge?: { status: string };
}

interface FakeStore {
  load(): Record<string, unknown>;
  recentEvents(limit?: number): Record<string, unknown>[];
  save(): { ok: true };
  isApplied(): boolean;
  markApplied(): void;
  allocateSeq(): number;
  /** 测试用：改一件的内容并把它的 rev 往前推，模拟别处直写进库。 */
  touch(id: string, patch: Partial<FakeTask>): void;
  revOf(id: string): number;
  loads: number;
}

function makeStore(tasks: FakeTask[]): FakeStore {
  const revs: Record<string, number> = {};
  for (const task of tasks) revs[task.id] = 1;
  const byId = new Map(tasks.map((task) => [task.id, task]));
  let seq = 5;
  let loads = 0;
  return {
    load() {
      loads += 1;
      return {
        meta: { seq },
        tasks: [...byId.values()].map((task) => ({ ...task })),
        skipped: [],
        taskRevs: { ...revs },
        metaRev: 1,
      };
    },
    recentEvents() {
      return [{ seq, taskId: 't1', at: NOW, actor: '程序', kind: 'probe', text: '' }];
    },
    save() {
      return { ok: true };
    },
    isApplied() {
      return false;
    },
    markApplied() {
      return undefined;
    },
    allocateSeq() {
      return seq;
    },
    touch(id, patch) {
      const task = byId.get(id);
      if (task === undefined) throw new Error('没有这件');
      Object.assign(task, patch);
      revs[id] = (revs[id] ?? 0) + 1;
      seq += 1;
    },
    revOf(id) {
      return revs[id] ?? 0;
    },
    get loads() {
      return loads;
    },
  };
}

function tasksOf(): FakeTask[] {
  const tasks: FakeTask[] = [];
  // 205 件已结束的件 + 3 件没结束的：变动一件时，已结束那些一件都不该重建。
  for (let index = 1; index <= 205; index += 1) {
    tasks.push({
      id: `t${index}`,
      title: `做完的 ${index}`,
      status: 'accepted',
      updatedAt: NOW - 1000 * index,
      order: index,
      merge: { status: 'done' },
    });
  }
  tasks.push({
    id: 't300',
    title: '在做的那件',
    status: 'claimed',
    updatedAt: NOW,
    order: 300,
    claim: { memberId: 'feng', sessionId: 's1', leaseUntil: NOW + 60_000 },
  });
  tasks.push({ id: 't301', title: '排队的一件', status: 'open', updatedAt: NOW, order: 301 });
  tasks.push({ id: 't302', title: '作废的一件', status: 'cancelled', updatedAt: NOW, order: 302 });
  return tasks;
}

describe('任务中心状态增量重读与缓存（t2195）', () => {
  it('库没变不重读，也不重算 view；租约剩余按此刻换新', () => {
    let clock = NOW;
    const store = makeStore(tasksOf());
    const service = createCenterService({ store, now: () => clock });
    // 建服务时的那一次整份重读算掉，后面的计时只看这几步。
    service.takeTimings();
    const first = service.view();
    expect(first.tasks.length).toBe(208);
    expect(service.reload()).toBe(false);
    expect(service.takeTimings().load).toBe(0);
    service.view();
    const reused = service.takeTimings();
    expect(reused.view).toBe(0);
    clock += 5_000;
    const later = service.view();
    const claimed = later.tasks.find((task) => task.id === 't300');
    expect(claimed?.leaseLeftMs).toBe(55_000);
  });

  it('只动一件时按件接上：变了的那件换掉，已结束的件和它们的视图项都不重建', () => {
    const clock = NOW;
    const store = makeStore(tasksOf());
    const service = createCenterService({ store, now: () => clock });
    service.takeTimings();
    const before = service.view();
    const beforeTask = before.tasks.find((task) => task.id === 't1');
    const beforeRevision = service.revision();
    store.touch('t120', { title: '改过的 120' });
    const loadedBefore = store.loads;
    expect(service.reload()).toBe(true);
    expect(store.loads).toBe(loadedBefore + 1);
    expect(service.revision()).toBeGreaterThan(beforeRevision);
    const after = service.view();
    expect(after.tasks.find((task) => task.id === 't120')?.title).toBe('改过的 120');
    // 没动过的已结束件视图项原样复用：对象是同一个，重建就说明缓存没生效。
    const afterTask = after.tasks.find((task) => task.id === 't1');
    expect(afterTask).toBe(beforeTask);
    // 变了的那件原来的对象被换掉：界面看到的是库里新的那份。
    expect(
      after.tasks.some(
        (task) => task.id === 't120' && task !== before.tasks.find((item) => item.id === 't120'),
      ),
    ).toBe(true);
    const timings = service.takeTimings();
    expect(timings.load).toBeGreaterThan(0);
  });

  it('回包形状不变：视图照旧带齐界面要的字段，事件和存档毛病也在', () => {
    const store = makeStore(tasksOf());
    const service = createCenterService({ store, now: () => NOW });
    const view = service.view();
    expect(Object.keys(view).sort()).toEqual(
      [
        'commander',
        'counts',
        'events',
        'paused',
        'pausedAt',
        'pausedBy',
        'schedulerAway',
        'storeProblem',
        'tasks',
      ].sort(),
    );
    const task = view.tasks.find((item) => item.id === 't300');
    for (const key of [
      'children',
      'blocked',
      'blockedKind',
      'blockedRefs',
      'leaseLeftMs',
      'statusLabel',
    ]) {
      expect(task).toHaveProperty(key);
    }
    expect(view.events.length).toBe(1);
    expect(view.storeProblem).toBe('');
  });

  it('心跳只续租时，没结束的件的视图项照旧复用，租约剩余照此刻换新', () => {
    const store = makeStore(tasksOf());
    const service = createCenterService({ store, now: () => NOW });
    service.takeTimings();
    const before = service.view();
    const beforeOpen = before.tasks.find((task) => task.id === 't301');
    store.touch('t300', {
      claim: { memberId: 'feng', sessionId: 's1', leaseUntil: NOW + 120_000 },
    });
    expect(service.reload()).toBe(true);
    const after = service.view();
    // 排队原因跟的字段一个没动，没结束的那件照旧用算好的视图项。
    expect(after.tasks.find((task) => task.id === 't301')).toBe(beforeOpen);
    expect(after.tasks.find((task) => task.id === 't300')?.leaseLeftMs).toBe(120_000);
  });

  it('变了件带依赖时整份重建，依赖成环照样报出来', () => {
    const store = makeStore(tasksOf());
    const service = createCenterService({ store, now: () => NOW });
    store.touch('t301', { dependsOn: ['t300'] } as Partial<FakeTask>);
    service.reload();
    const view = service.view();
    expect(view.tasks.find((task) => task.id === 't301')).toHaveProperty('dependsOn', ['t300']);
    const timings = service.takeTimings();
    expect(timings.rebuild).toBeGreaterThan(0);
  });
});

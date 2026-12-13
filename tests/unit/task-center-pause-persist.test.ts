import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

interface MetaShape {
  seq?: number;
  paused?: boolean;
  pausedBy?: string;
  pausedAt?: number;
  schedulerSeenAt?: number;
}

interface MemoryLoad {
  meta: MetaShape | null;
  tasks: unknown[];
  skipped: string[];
}

/** 内存存档：照 task-center:store 的形状，存进去的 meta 换成新对象，读的时候交出新副本。 */
function memoryStore() {
  let meta: MetaShape | null = null;
  const tasks: unknown[] = [];
  return {
    load: (): MemoryLoad => ({
      meta: meta === null ? null : { ...meta },
      tasks: [...tasks],
      skipped: [],
    }),
    recentEvents: () => [],
    save: (_tasks: unknown[], nextMeta: MetaShape) => {
      meta = { ...nextMeta };
      return undefined;
    },
    storedMeta: (): MetaShape | null => (meta === null ? null : { ...meta }),
  };
}

interface ViewLike {
  paused: boolean;
  pausedBy: string;
  pausedAt: number;
  storeProblem: string;
}

interface ServiceLike {
  view(): ViewLike;
  setPaused(actor: unknown, paused: boolean): { ok: boolean; error: string };
}

const user = { role: 'user', memberId: 'user' } as const;

describe('任务中心：谁关的自动派、几点关的跟着存档', () => {
  it('user 关自动派后从同一存档新建服务，pausedBy 是 user、pausedAt 是关的时刻', () => {
    const store = memoryStore();
    const closedAt = 1_764_000_000_000;
    const first = createCenterService({ store, now: () => closedAt }) as ServiceLike;

    const closed = first.setPaused(user, true);
    expect(closed.ok).toBe(true);
    // 存档的 meta 行里就带着这两项，不是只记在事件表里。
    expect(store.storedMeta()?.paused).toBe(true);
    expect(store.storedMeta()?.pausedBy).toBe('user');
    expect(store.storedMeta()?.pausedAt).toBe(closedAt);

    // 新起一个服务（相当于 10 秒重读或重启后）从同一份存档载入。
    const second = createCenterService({ store, now: () => closedAt + 10_000 }) as ServiceLike;
    const view = second.view();
    expect(view.paused).toBe(true);
    expect(view.pausedBy).toBe('user');
    expect(view.pausedAt).toBe(closedAt);
  });

  it('重新打开自动派后再从存档载入，pausedBy、pausedAt 清空', () => {
    const store = memoryStore();
    const closedAt = 1_764_000_100_000;
    const reopenedAt = closedAt + 60_000;
    const first = createCenterService({ store, now: () => closedAt }) as ServiceLike;
    expect(first.setPaused(user, true).ok).toBe(true);

    const second = createCenterService({ store, now: () => reopenedAt }) as ServiceLike;
    expect(second.view().pausedBy).toBe('user');
    const reopened = second.setPaused(user, false);
    expect(reopened.ok).toBe(true);
    expect(store.storedMeta()?.paused).toBe(false);

    const third = createCenterService({ store, now: () => reopenedAt + 10_000 }) as ServiceLike;
    const view = third.view();
    expect(view.paused).toBe(false);
    expect(view.pausedBy).toBe('');
    expect(view.pausedAt).toBe(0);
  });
});

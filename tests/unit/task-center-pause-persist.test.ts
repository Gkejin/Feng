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
function memoryStore(seed: MetaShape | null = null) {
  let meta: MetaShape | null = seed === null ? null : { ...seed };
  const tasks = new Map<string, unknown>();
  return {
    load: (): MemoryLoad => ({
      meta: meta === null ? null : { ...meta },
      tasks: [...tasks.values()],
      skipped: [],
    }),
    recentEvents: () => [],
    save: (changed: { id: string }[], nextMeta: MetaShape) => {
      for (const task of changed) tasks.set(task.id, JSON.parse(JSON.stringify(task)));
      meta = { ...nextMeta };
      return undefined;
    },
    storedMeta: (): MetaShape | null => (meta === null ? null : { ...meta }),
  };
}

interface ServiceLike {
  view(): Record<string, unknown> & { tasks: { id: string; dispatchRequested?: boolean }[] };
  act(
    action: string,
    actor: unknown,
    input: unknown,
  ): { ok: boolean; error: string; task?: { id: string } };
}

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;

/**
 * 「自动派给成员」开关去掉了（2026-12-14，任务中心不自动派）：老版本存档 meta 里留着的
 * paused / pausedBy / pausedAt 读进来不再起作用，新存档也不再写这几项。
 */
describe('任务中心：老存档里的自动派暂停记号不再起作用', () => {
  it('老存档 meta 带 paused:true：照常载入，视图不带暂停，存回去也不再写这几项', () => {
    const store = memoryStore({ seq: 3, paused: true, pausedBy: 'user', pausedAt: 1 });
    const service = createCenterService({
      store,
      now: () => 1_764_000_000_000,
    }) as unknown as ServiceLike;
    const view = service.view();
    expect('paused' in view).toBe(false);
    expect('pausedBy' in view).toBe(false);
    const published = service.act('publish', scheduler, {
      title: '改登录页',
      goal: '登录按钮点了有反应',
      repoPath: 'D:/仓库',
      writeScope: ['src/login'],
      steps: ['改按钮'],
      verify: 'npx vitest run src/login',
      dispatchNow: true,
    });
    expect(published.error).toBe('');
    expect(store.storedMeta()?.paused).toBeUndefined();
    expect(store.storedMeta()?.pausedBy).toBeUndefined();
    // 序号照老存档接着排，派出记号随件存下。
    expect(published.task?.id).toBe('t4');
    const reloaded = createCenterService({
      store,
      now: () => 1_764_000_010_000,
    }) as unknown as ServiceLike;
    expect(reloaded.view().tasks.find((task) => task.id === 't4')?.dispatchRequested).toBe(true);
  });
});

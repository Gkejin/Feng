import { describe, expect, it } from 'vitest';

// 看门狗那两个导出还没写进 center.d.mts：按仓库里已有的写法收窄一次类型，运行时用的就是真函数。
const {
  accept,
  attachWorktree,
  claim,
  createCenter,
  heartbeat,
  mergeDone,
  nextWatchDeadline,
  publish,
  REAL_ACTIVITY_LOST_MS,
  renew,
  REVIEW_NUDGE_MS,
  SELF_LEASE_MS,
  startBySelf,
  submit,
  sweep,
} = (await import('../../plugins/task-board/center.mjs')) as unknown as {
  accept: (center: Center, actor: Actor, input: object, now: number) => Result;
  attachWorktree: (center: Center, actor: Actor, input: object, now: number) => Result;
  claim: (center: Center, actor: Actor, input: object, now: number) => Result;
  createCenter: (snapshot?: unknown) => Center;
  heartbeat: (center: Center, actor: Actor, input: object, now: number) => Result;
  mergeDone: (center: Center, actor: Actor, input: object, now: number) => Result;
  nextWatchDeadline: (center: Center | { tasks: Task[] }, now: number) => number | null;
  publish: (center: Center, actor: Actor, input: object, now: number) => Result;
  REAL_ACTIVITY_LOST_MS: number;
  renew: (center: Center, actor: Actor, input: object, now: number) => Result;
  REVIEW_NUDGE_MS: number;
  SELF_LEASE_MS: number;
  startBySelf: (center: Center, actor: Actor, input: object, now: number) => Result;
  submit: (center: Center, actor: Actor, input: object, now: number) => Result;
  sweep: (center: Center, now: number) => Result;
};

interface Claim {
  lastRealAt?: number;
  leaseUntil?: number;
  heartbeatAt?: number;
  bySelf?: boolean;
  [key: string]: unknown;
}
interface Task {
  id: string;
  status: string;
  claim: Claim | null;
  merge?: { status?: string; nextRetryAt?: number } | null;
  [key: string]: unknown;
}
interface Center {
  tasks: Map<string, Task>;
}
interface Actor {
  role: string;
  memberId?: string;
  sessionId?: string;
}
interface Event {
  kind: string;
  text: string;
}
interface Result {
  ok: boolean;
  error: string;
  task?: Task;
  events: Event[];
  changed: string[];
}

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const dispatcher = { role: 'dispatcher' } as const;
const executor = { role: 'executor', memberId: 'feng', sessionId: 'feng-s1' } as const;
const NOW = 1_000_000;
const MINUTE = 60_000;

function published(center: Center, extra: Record<string, unknown> = {}): string {
  const result = publish(
    center,
    scheduler,
    {
      title: '改登录页',
      goal: '登录按钮点了有反应',
      repoPath: 'D:/仓库',
      writeScope: ['src/login'],
      steps: ['改 src/login/Button.tsx 的点击处理', '跑单测'],
      verify: 'npx vitest run src/login',
      ...extra,
    },
    NOW,
  );
  expect(result.error).toBe('');
  return result.task!.id;
}

function claimedAt(center: Center, memberId = 'feng', sessionId = 'feng-s1'): string {
  published(center);
  const result = claim(center, dispatcher, { memberId, sessionId }, NOW);
  expect(result.error).toBe('');
  return result.task!.id;
}

describe('任务中心：外部超时看门狗该在什么时候唤醒', () => {
  it('空闲时不挂看门狗：没有活、只有排队中的件都回 null', () => {
    const center = createCenter();
    expect(nextWatchDeadline(center, NOW)).toBe(null);
    published(center);
    expect(nextWatchDeadline(center, NOW)).toBe(null);
  });

  it('领了活按真动静 5 分钟挂：报平安不往后推，报进展才往后推', () => {
    const center = createCenter();
    const id = claimedAt(center);
    expect(nextWatchDeadline(center, NOW)).toBe(NOW + REAL_ACTIVITY_LOST_MS);
    expect(heartbeat(center, executor, { taskId: id }, NOW + 2 * MINUTE).error).toBe('');
    // 心跳刷了两次，真动静还停在领活那一刻：到点还是那一个。
    expect(nextWatchDeadline(center, NOW + 2 * MINUTE)).toBe(NOW + REAL_ACTIVITY_LOST_MS);
    expect(renew(center, executor, { taskId: id, note: '改到按钮了' }, NOW + 3 * MINUTE).ok).toBe(
      true,
    );
    expect(nextWatchDeadline(center, NOW + 3 * MINUTE)).toBe(
      NOW + 3 * MINUTE + REAL_ACTIVITY_LOST_MS,
    );
  });

  it('正在做的那一步在自己超时里时按那一步挂，不按 5 分钟误杀长命令', () => {
    const center = createCenter();
    const id = claimedAt(center);
    expect(
      heartbeat(
        center,
        executor,
        { taskId: id, doing: '跑整套界面', doingSince: NOW, doingTimeoutMs: 20 * MINUTE },
        NOW,
      ).error,
    ).toBe('');
    expect(nextWatchDeadline(center, NOW + 2 * MINUTE)).toBe(NOW + 20 * MINUTE);
    // 那一步超时了：下一次唤醒就在到点这一刻，到点判失联。
    expect(nextWatchDeadline(center, NOW + 21 * MINUTE)).toBe(NOW + 20 * MINUTE);
    // 会话一直报着平安（每 30 秒一次）：救不了超过自己超时的那一步。
    expect(
      heartbeat(center, executor, { taskId: id, doing: '跑整套界面' }, NOW + 20 * MINUTE - 2).error,
    ).toBe('');
    const result = sweep(center, NOW + 20 * MINUTE + 1);
    expect(result.changed).toEqual([id]);
    expect(result.events[0]?.text).toBe('20 分钟没有进展（正在 跑整套界面），标失联、放开文件');
    expect(nextWatchDeadline(center, NOW + 20 * MINUTE + 1)).toBe(null);
  });

  it('主会话自己接的按 4 小时租期挂，不按成员的 5 分钟', () => {
    const center = createCenter();
    const id = published(center);
    expect(
      startBySelf(
        center,
        scheduler,
        { taskId: id, who: 'Claude 主会话', sessionId: 'main-s1' },
        NOW,
      ).error,
    ).toBe('');
    expect(nextWatchDeadline(center, NOW)).toBe(NOW + SELF_LEASE_MS);
    expect(sweep(center, NOW + REAL_ACTIVITY_LOST_MS + 1).changed).toEqual([]);
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(sweep(center, NOW + SELF_LEASE_MS + 1).changed).toEqual([id]);
  });

  it('待验收该催、改动该再并的时刻也算到期：催过、次数用完就不再等', () => {
    const center = createCenter();
    const id = claimedAt(center);
    expect(
      attachWorktree(center, dispatcher, { taskId: id, worktreePath: 'D:/副本/t1' }, NOW).ok,
    ).toBe(true);
    expect(
      submit(center, dispatcher, { taskId: id, changedFiles: ['src/login/a.ts'] }, NOW).ok,
    ).toBe(true);
    expect(nextWatchDeadline(center, NOW)).toBe(NOW + REVIEW_NUDGE_MS);
    // 到点催一次验；催过以后不再算这个到期时刻。
    const nudged = sweep(center, NOW + REVIEW_NUDGE_MS + 1);
    expect(nudged.events.map((item) => item.kind)).toEqual(['awaiting_review_too_long']);
    expect(center.tasks.get(id)?.status).toBe('submitted');
    expect(nextWatchDeadline(center, NOW + REVIEW_NUDGE_MS + 1)).toBe(null);

    expect(accept(center, scheduler, { taskId: id }, NOW + REVIEW_NUDGE_MS + 2).ok).toBe(true);
    expect(
      mergeDone(center, dispatcher, { taskId: id, ok: false, error: '冲突 a.ts' }, NOW + 1).ok,
    ).toBe(true);
    const merge = center.tasks.get(id)?.merge;
    expect(merge?.status).toBe('blocked');
    expect(nextWatchDeadline(center, NOW + 1)).toBe(merge?.nextRetryAt);
  });

  it('老存档没有真动静字段按领取时刻算；进行中却没有领取记录的当场唤醒回收', () => {
    const legacy = createCenter({
      tasks: [
        {
          id: 't1',
          status: 'claimed',
          title: '老件',
          claim: {
            memberId: 'feng',
            sessionId: 's1',
            claimedAt: NOW,
            leaseUntil: NOW + 30 * MINUTE,
          },
        },
      ],
    });
    expect(nextWatchDeadline(legacy, NOW)).toBe(NOW + REAL_ACTIVITY_LOST_MS);

    const broken = createCenter({
      tasks: [{ id: 't2', status: 'claimed', title: '没领取记录的件' }],
    });
    expect(nextWatchDeadline(broken, NOW)).toBe(NOW);
    expect(sweep(broken, NOW).changed).toEqual(['t2']);
    expect(nextWatchDeadline(broken, NOW)).toBe(null);
  });

  it('viewCenter 的整份（tasks 是数组）也能算到期：服务端不必拿到内部 Map', () => {
    const center = createCenter();
    const id = claimedAt(center);
    const view = { tasks: [...center.tasks.values()] };
    expect(nextWatchDeadline(view, NOW)).toBe(NOW + REAL_ACTIVITY_LOST_MS);
    expect(heartbeat(center, executor, { taskId: id }, NOW).error).toBe('');
    expect(nextWatchDeadline(view, NOW)).toBe(NOW + REAL_ACTIVITY_LOST_MS);
  });
});

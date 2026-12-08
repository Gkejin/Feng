import { describe, expect, it } from 'vitest';

// 看门狗那两个导出还没写进 center.d.mts：按仓库里已有的写法收窄一次类型，运行时用的就是真函数。
const {
  accept,
  attachWorktree,
  claim,
  createCenter,
  heartbeat,
  LEASE_MS,
  mergeDone,
  nextWatchDeadline,
  processExited,
  publish,
  REAL_ACTIVITY_LOST_MS,
  renew,
  REVIEW_NUDGE_MS,
  SELF_LEASE_MS,
  startBySelf,
  submit,
  sweep,
  WATCH_ALERT_REPEAT_MS,
} = (await import('../../plugins/task-board/center.mjs')) as unknown as {
  accept: (center: Center, actor: Actor, input: object, now: number) => Result;
  attachWorktree: (center: Center, actor: Actor, input: object, now: number) => Result;
  claim: (center: Center, actor: Actor, input: object, now: number) => Result;
  createCenter: (snapshot?: unknown) => Center;
  heartbeat: (center: Center, actor: Actor, input: object, now: number) => Result;
  LEASE_MS: number;
  mergeDone: (center: Center, actor: Actor, input: object, now: number) => Result;
  nextWatchDeadline: (center: Center | { tasks: Task[] }, now: number) => number | null;
  processExited: (center: Center, actor: Actor, input: object, now: number) => Result;
  publish: (center: Center, actor: Actor, input: object, now: number) => Result;
  REAL_ACTIVITY_LOST_MS: number;
  renew: (center: Center, actor: Actor, input: object, now: number) => Result;
  REVIEW_NUDGE_MS: number;
  SELF_LEASE_MS: number;
  startBySelf: (center: Center, actor: Actor, input: object, now: number) => Result;
  submit: (center: Center, actor: Actor, input: object, now: number) => Result;
  sweep: (center: Center, now: number) => Result;
  WATCH_ALERT_REPEAT_MS: number;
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

function bySession(sessionId: string): Actor {
  return { role: 'dispatcher', sessionId };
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
    // 心跳报到第 4 分钟就断了：到声明时限时心跳也断，照样当场判失联。
    expect(
      heartbeat(center, executor, { taskId: id, doing: '跑整套界面' }, NOW + 4 * MINUTE).error,
    ).toBe('');
    const at = NOW + 20 * MINUTE + 1;
    const result = sweep(center, at);
    expect(result.changed).toEqual([id]);
    expect(result.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(center.tasks.get(id)?.claim?.['watchAlert']).toMatchObject({
      kind: 'doing_timeout',
      repeatCount: 1,
    });
    expect(nextWatchDeadline(center, at)).toBe(at + WATCH_ALERT_REPEAT_MS);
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
    const result = sweep(center, NOW + SELF_LEASE_MS + 1);
    expect(result.changed).toEqual([id]);
    expect(result.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(center.tasks.get(id)?.status).toBe('claimed');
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
    expect(nudged.events.map((item) => item.kind)).toEqual([
      'awaiting_review_too_long',
      'auto_accept_skipped',
    ]);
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

  it('老存档领取记录缺 leaseUntil（或存成 NaN）补上租约：看门狗照醒、到期按失联回收', () => {
    const center = createCenter({
      tasks: [
        {
          id: 't3',
          status: 'claimed',
          title: '缺租约到期时刻的老件',
          claim: {
            memberId: 'main-brain',
            sessionId: 'main-s1',
            bySelf: true,
            claimedAt: NOW,
          },
        },
        {
          id: 't4',
          status: 'claimed',
          title: '租约到期时刻存成 NaN 的老件',
          claim: {
            memberId: 'main-brain',
            sessionId: 'main-s2',
            bySelf: true,
            claimedAt: NOW,
            leaseUntil: Number.NaN,
          },
        },
      ],
    });
    // 加载时就补上有限数租约到期时刻，看门狗不再回 null。
    expect(center.tasks.get('t3')?.claim?.leaseUntil).toBe(NOW + LEASE_MS);
    expect(center.tasks.get('t4')?.claim?.leaseUntil).toBe(NOW + LEASE_MS);
    const deadline = nextWatchDeadline(center, NOW)!;
    expect(deadline).toBe(NOW + LEASE_MS);
    // 到那一刻醒来只报警，领取记录和写范围都还在。
    expect(sweep(center, deadline).changed).toEqual(['t3', 't4']);
    expect(center.tasks.get('t3')?.status).toBe('claimed');
    expect(center.tasks.get('t4')?.status).toBe('claimed');
    expect(nextWatchDeadline(center, deadline)).toBe(deadline + WATCH_ALERT_REPEAT_MS);
  });

  it('viewCenter 的整份（tasks 是数组）也能算到期：服务端不必拿到内部 Map', () => {
    const center = createCenter();
    const id = claimedAt(center);
    const view = { tasks: [...center.tasks.values()] };
    expect(nextWatchDeadline(view, NOW)).toBe(NOW + REAL_ACTIVITY_LOST_MS);
    expect(heartbeat(center, executor, { taskId: id }, NOW).error).toBe('');
    expect(nextWatchDeadline(view, NOW)).toBe(NOW + REAL_ACTIVITY_LOST_MS);
  });

  it('只报平安、不带 doing：5 分钟没有真动静照样判失联', () => {
    const center = createCenter();
    const id = claimedAt(center);
    // 每 30 秒报一次平安，一直报到 4 分钟：进程在，但一件真事也没干。
    for (let at = NOW; at <= NOW + 4 * MINUTE; at += 30_000) {
      expect(heartbeat(center, executor, { taskId: id }, at).error).toBe('');
    }
    expect(nextWatchDeadline(center, NOW + 4 * MINUTE)).toBe(NOW + REAL_ACTIVITY_LOST_MS);
    expect(sweep(center, NOW + REAL_ACTIVITY_LOST_MS).changed).toEqual([]);
    const alerted = sweep(center, NOW + REAL_ACTIVITY_LOST_MS + 1);
    expect(alerted.changed).toEqual([id]);
    expect(alerted.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(alerted.events[0]?.text).toContain('没有真动静');
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('带 15 分钟 doing 的慢命令：第 8 分钟不按 5 分钟误杀，第 16 分钟判失联', () => {
    const center = createCenter();
    const id = claimedAt(center);
    // 命令一开始就声明这一步要等 15 分钟（等 Gemini 深度研究这类）；跑长命令时心跳报不上来，
    // 最后一条停在 1 分钟——按 5 分钟那条早就该误杀了，声明期内不算失联。
    expect(
      heartbeat(
        center,
        executor,
        {
          taskId: id,
          doing: 'bash 等 Gemini 深度研究',
          doingSince: NOW,
          doingTimeoutMs: 15 * MINUTE,
        },
        NOW,
      ).error,
    ).toBe('');
    expect(
      heartbeat(center, executor, { taskId: id, doing: 'bash 等 Gemini 深度研究' }, NOW + MINUTE)
        .error,
    ).toBe('');

    expect(nextWatchDeadline(center, NOW + 8 * MINUTE)).toBe(NOW + 15 * MINUTE);
    expect(sweep(center, NOW + 8 * MINUTE).changed).toEqual([]);
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(center.tasks.get(id)?.claim?.['hung']).toBeUndefined();

    // 16 分钟：超过它自己声明的 15 分钟，当场判失联，不再往后等。
    const late = sweep(center, NOW + 16 * MINUTE);
    expect(late.changed).toEqual([id]);
    expect(late.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(late.events[0]?.text).toContain('15 分钟没有进展');
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('声明的时限最多认 30 分钟：报 1 小时也按 30 分钟判', () => {
    const center = createCenter();
    const id = claimedAt(center);
    expect(
      heartbeat(
        center,
        executor,
        { taskId: id, doing: '跑长命令', doingSince: NOW, doingTimeoutMs: 60 * MINUTE },
        NOW,
      ).error,
    ).toBe('');
    expect(nextWatchDeadline(center, NOW + 2 * MINUTE)).toBe(NOW + 30 * MINUTE);
    expect(sweep(center, NOW + 30 * MINUTE).changed).toEqual([]);
    const alerted = sweep(center, NOW + 30 * MINUTE + 1);
    expect(alerted.changed).toEqual([id]);
    expect(alerted.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(alerted.events[0]?.text).toContain('30 分钟没有进展');
  });

  it('工具跑完报空 doing：长命令的窗口当场收掉，真动静刷到跑完那一刻', () => {
    const center = createCenter();
    const id = claimedAt(center);
    expect(
      heartbeat(
        center,
        executor,
        { taskId: id, doing: 'bash 跑 20 分钟', doingSince: NOW, doingTimeoutMs: 20 * MINUTE },
        NOW,
      ).error,
    ).toBe('');
    // 工具跑完：doing 报空 + activity，窗口收掉，真动静从这一刻重新算。
    expect(
      heartbeat(center, executor, { taskId: id, doing: '', activity: true }, NOW + 2 * MINUTE)
        .error,
    ).toBe('');
    expect(center.tasks.get(id)?.claim?.['doing']).toBeUndefined();
    expect(center.tasks.get(id)?.claim?.['doingTimeoutMs']).toBeUndefined();
    expect(center.tasks.get(id)?.claim?.lastRealAt).toBe(NOW + 2 * MINUTE);
    expect(nextWatchDeadline(center, NOW + 2 * MINUTE)).toBe(
      NOW + 2 * MINUTE + REAL_ACTIVITY_LOST_MS,
    );
    // 之后只报平安、不再刷真动静：5 分钟一到照样判失联，不再等那 20 分钟。
    for (let at = NOW + 2 * MINUTE; at <= NOW + 7 * MINUTE; at += 30_000) {
      expect(heartbeat(center, executor, { taskId: id, doing: '' }, at).error).toBe('');
    }
    expect(sweep(center, NOW + 7 * MINUTE).changed).toEqual([]);
    expect(sweep(center, NOW + 7 * MINUTE + 1).changed).toEqual([id]);
  });
});

describe('任务中心：到声明时限时按心跳续租，失联后还能补交', () => {
  it('到了声明的时限心跳还新鲜：续租，不判失联', () => {
    const center = createCenter();
    const id = claimedAt(center);
    // 声明这一步等 10 分钟，之后每 30 秒报一次平安，一直报到第 10 分钟。
    expect(
      heartbeat(
        center,
        executor,
        { taskId: id, doing: '跑整套界面', doingSince: NOW, doingTimeoutMs: 10 * MINUTE },
        NOW,
      ).error,
    ).toBe('');
    for (let at = NOW + 30_000; at <= NOW + 10 * MINUTE; at += 30_000) {
      expect(heartbeat(center, executor, { taskId: id, doing: '跑整套界面' }, at).error).toBe('');
    }
    // 第 10 分钟整到点：心跳还在，成员还在跑，不判失联，窗口从这一刻往后推。
    const alerted = sweep(center, NOW + 10 * MINUTE + 1);
    expect(alerted.changed).toEqual([id]);
    expect(alerted.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(center.tasks.get(id)?.claim?.['doingSince']).toBe(NOW);
    const at = NOW + 10 * MINUTE + 1;
    expect(nextWatchDeadline(center, at)).toBe(at + WATCH_ALERT_REPEAT_MS);
    // 心跳接着报：续上的窗口里也不判失联。
    for (let at = NOW + 11 * MINUTE; at <= NOW + 15 * MINUTE; at += 30_000) {
      expect(heartbeat(center, executor, { taskId: id, doing: '跑整套界面' }, at).error).toBe('');
    }
    expect(sweep(center, NOW + 15 * MINUTE).changed).toEqual([]);
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('心跳也断才失联：时限到了、心跳断了 6 分钟，当场判失联', () => {
    const center = createCenter();
    const id = claimedAt(center);
    expect(
      heartbeat(
        center,
        executor,
        { taskId: id, doing: '跑整套界面', doingSince: NOW, doingTimeoutMs: 10 * MINUTE },
        NOW,
      ).error,
    ).toBe('');
    // 报到第 9 分钟，然后会话死了：时限到了，心跳也断了。
    for (let at = NOW + 30_000; at <= NOW + 9 * MINUTE; at += 30_000) {
      expect(heartbeat(center, executor, { taskId: id, doing: '跑整套界面' }, at).error).toBe('');
    }
    const alerted = sweep(center, NOW + 15 * MINUTE + 1);
    expect(alerted.changed).toEqual([id]);
    expect(alerted.events.map((item) => item.kind)).toEqual(['watch_alert']);
    expect(alerted.events[0]?.text).toContain('10 分钟没有进展');
    expect(center.tasks.get(id)?.status).toBe('claimed');
    expect(center.tasks.get(id)?.claim).not.toBeNull();
  });

  it('失联后同一个会话带同一代际号补交：转待验收，不再只留在会话记录里', () => {
    const center = createCenter();
    const id = claimedAt(center);
    const epoch = center.tasks.get(id)?.['claimEpoch'];
    // 真进程退出才标失联、留下领取现场；超时预警本身不清 claim。
    const exited = processExited(
      center,
      dispatcher,
      { taskId: id, reason: '进程退出', tail: '' },
      NOW + 30 * MINUTE + 1,
    );
    expect(exited.error).toBe('');
    expect(center.tasks.get(id)?.status).toBe('lost');
    const late = NOW + 32 * MINUTE;
    // 别的会话、代际号对不上、不带会话的补交照旧拒。
    const otherSession = submit(center, bySession('feng-s2'), { taskId: id }, late);
    expect(otherSession.ok).toBe(false);
    const otherEpoch = submit(
      center,
      bySession('feng-s1'),
      { taskId: id, claimEpoch: Number(epoch) + 1 },
      late,
    );
    expect(otherEpoch.ok).toBe(false);
    expect(submit(center, dispatcher, { taskId: id, claimEpoch: epoch }, late).ok).toBe(false);
    expect(center.tasks.get(id)?.status).toBe('lost');

    // 同一个会话、同一代际号：收下，转待验收。
    const result = submit(
      center,
      bySession('feng-s1'),
      {
        taskId: id,
        claimEpoch: epoch,
        summary: '补交：按钮改好了',
        changedFiles: ['src/login/a.ts'],
      },
      late,
    );
    expect(result.error).toBe('');
    expect(result.ok).toBe(true);
    const task = center.tasks.get(id);
    expect(task?.status).toBe('submitted');
    expect(task?.['submission']).toEqual(
      expect.objectContaining({
        at: late,
        summary: '补交：按钮改好了',
        changedFiles: ['src/login/a.ts'],
        memberId: 'feng',
      }),
    );
    expect(result.events.map((item) => item.kind)).toEqual(['submitted']);
    expect(result.events[0]?.text).toBe('失联后补交：交了：补交：按钮改好了');
  });
});

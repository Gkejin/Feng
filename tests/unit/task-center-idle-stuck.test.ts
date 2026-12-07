import { describe, expect, it } from 'vitest';

// 判卡住的两个导出还没写进 center.d.mts：按现有写法收窄类型，运行时用的就是真函数。
const {
  claim,
  createCenter,
  heartbeat,
  nextWatchDeadline,
  publish,
  SESSION_IDLE_STUCK_MS,
  sweep,
  VIDEO_SESSION_IDLE_STUCK_MS,
} = (await import('../../plugins/task-board/center.mjs')) as unknown as {
  claim: (center: Center, actor: Actor, input: object, now: number) => Result;
  createCenter: (snapshot?: unknown) => Center;
  heartbeat: (center: Center, actor: Actor, input: object, now: number) => Result;
  nextWatchDeadline: (center: Center, now: number) => number | null;
  publish: (center: Center, actor: Actor, input: object, now: number) => Result;
  SESSION_IDLE_STUCK_MS: number;
  sweep: (center: Center, now: number) => Result;
  VIDEO_SESSION_IDLE_STUCK_MS: number;
};

interface Claim {
  sessionActivityAt?: number;
  [key: string]: unknown;
}
interface Task {
  id: string;
  status: string;
  stuckReason?: string;
  claim: Claim | null;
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
const NOW = 1_000_000;
const MIN = 60_000;

function claimed(model = ''): { center: Center; taskId: string } {
  const center = createCenter();
  const published = publish(
    center,
    scheduler,
    {
      title: '改登录页',
      goal: '有反应',
      repoPath: 'D:/仓库',
      writeScope: ['src'],
      steps: ['改'],
      verify: '跑单测',
    },
    NOW,
  );
  expect(published.error).toBe('');
  const result = claim(center, dispatcher, { memberId: 'feng', sessionId: 's1', model }, NOW);
  expect(result.error).toBe('');
  return { center, taskId: result.task!.id };
}

describe('任务中心：按会话动静判卡住', () => {
  it('2 分 59 秒有模型事件不判，再过 3 分钟没事件才判卡住并通知', () => {
    expect(SESSION_IDLE_STUCK_MS).toBe(3 * MIN);
    const { center, taskId } = claimed();
    heartbeat(center, dispatcher, { taskId, sessionTracked: true }, NOW);
    heartbeat(center, dispatcher, { taskId, sessionActivity: true }, NOW + 2 * MIN + 59_000);
    const early = sweep(center, NOW + 3 * MIN);
    expect(early.events.filter((item) => item.kind === 'no_progress')).toHaveLength(0);
    expect(center.tasks.get(taskId)!.status).toBe('claimed');
    // 下一次唤醒应该正好在最后一条事件之后的 3 分钟。
    expect(nextWatchDeadline(center, NOW + 3 * MIN)).toBe(NOW + 2 * MIN + 59_000 + 3 * MIN);
    const stuck = sweep(center, NOW + 5 * MIN + 59_000 + 1);
    expect(center.tasks.get(taskId)!.status).toBe('stuck');
    expect(
      stuck.events.some((item) => item.kind === 'no_progress' && item.text.includes('模型请求')),
    ).toBe(true);
  });

  it('3 分钟无事件当场判卡住并通知派活方', () => {
    const { center, taskId } = claimed();
    heartbeat(center, dispatcher, { taskId, sessionTracked: true }, NOW);
    const result = sweep(center, NOW + 3 * MIN + 1);
    expect(center.tasks.get(taskId)!.status).toBe('stuck');
    expect(center.tasks.get(taskId)!.stuckReason).toContain('模型请求、思考或输出');
    expect(result.events.some((item) => item.kind === 'no_progress')).toBe(true);
    expect(result.changed).toContain(taskId);
  });

  it('心跳带着长命令时也按 3 分钟挂唤醒点：到点 sweep 判卡住，不拖到长命令的时限', () => {
    const { center, taskId } = claimed();
    // 会话标了按模型动静判活，同时正在等一条自己声明 10 分钟的长命令。
    heartbeat(
      center,
      dispatcher,
      { taskId, sessionTracked: true, doing: '跑长命令', doingTimeoutMs: 10 * MIN },
      NOW,
    );
    // 唤醒点取最早的一个：最后一次模型动静 + 3 分钟，而不是长命令的 10 分钟。
    expect(nextWatchDeadline(center, NOW)).toBe(NOW + 3 * MIN);
    // 到那一刻之前不误杀。
    expect(
      sweep(center, NOW + 3 * MIN).events.filter((item) => item.kind === 'no_progress'),
    ).toHaveLength(0);
    expect(center.tasks.get(taskId)!.status).toBe('claimed');
    // 到点就判卡住、通知派活方，长命令声明的 10 分钟还没到也一样。
    const stuck = sweep(center, NOW + 3 * MIN + 1);
    expect(center.tasks.get(taskId)!.status).toBe('stuck');
    expect(center.tasks.get(taskId)!.stuckReason).toContain('模型请求、思考或输出');
    expect(
      stuck.events.some((item) => item.kind === 'no_progress' && item.text.includes('模型请求')),
    ).toBe(true);
    expect(stuck.changed).toContain(taskId);
  });

  it('生成类成员放到 5 分钟', () => {
    expect(VIDEO_SESSION_IDLE_STUCK_MS).toBe(5 * MIN);
    const { center, taskId } = claimed('video');
    heartbeat(center, dispatcher, { taskId, sessionTracked: true }, NOW);
    expect(
      sweep(center, NOW + 3 * MIN + 1).events.some((item) => item.kind === 'no_progress'),
    ).toBe(false);
    expect(center.tasks.get(taskId)!.status).toBe('claimed');
    const result = sweep(center, NOW + 5 * MIN + 1);
    expect(center.tasks.get(taskId)!.status).toBe('stuck');
    expect(result.events.some((item) => item.kind === 'no_progress')).toBe(true);
  });
});

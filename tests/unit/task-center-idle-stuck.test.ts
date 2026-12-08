import { describe, expect, it } from 'vitest';

// 看门狗的导出按仓库已有写法收窄类型，运行时用的是真函数。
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
  watchAlert?: { kind: string; reason: string; detail: string; repeatCount: number };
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
  requiresSupervisor?: boolean;
  autoKilled?: boolean;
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

function alertOf(task: Task | undefined) {
  return task?.claim?.watchAlert;
}

describe('任务中心：会话没动静只报警不判卡住', () => {
  it('2 分 59 秒有模型事件不报警，再过 3 分钟没事件才报警', () => {
    expect(SESSION_IDLE_STUCK_MS).toBe(3 * MIN);
    const { center, taskId } = claimed();
    heartbeat(center, dispatcher, { taskId, sessionTracked: true }, NOW);
    heartbeat(center, dispatcher, { taskId, sessionActivity: true }, NOW + 2 * MIN + 59_000);
    const early = sweep(center, NOW + 3 * MIN);
    expect(early.events.filter((item) => item.kind === 'watch_alert')).toHaveLength(0);
    expect(center.tasks.get(taskId)!.status).toBe('claimed');
    // 下一次唤醒应该正好在最后一条事件之后的 3 分钟。
    expect(nextWatchDeadline(center, NOW + 3 * MIN)).toBe(NOW + 2 * MIN + 59_000 + 3 * MIN);
    const late = sweep(center, NOW + 5 * MIN + 59_000 + 1);
    expect(center.tasks.get(taskId)!.status).toBe('claimed');
    expect(
      late.events.some((item) => item.kind === 'watch_alert' && item.text.includes('模型请求')),
    ).toBe(true);
    expect(alertOf(center.tasks.get(taskId))).toMatchObject({
      kind: 'session_idle',
      repeatCount: 1,
    });
    expect(late.events[0]?.requiresSupervisor).toBe(true);
    expect(late.events[0]?.autoKilled).toBe(false);
  });

  it('3 分钟无事件只发预警，不改状态、不清领取记录、不写卡住原因', () => {
    const { center, taskId } = claimed();
    heartbeat(center, dispatcher, { taskId, sessionTracked: true }, NOW);
    const result = sweep(center, NOW + 3 * MIN + 1);
    expect(center.tasks.get(taskId)!.status).toBe('claimed');
    expect(center.tasks.get(taskId)!.claim).not.toBeNull();
    expect(center.tasks.get(taskId)!.stuckReason).toBe('');
    expect(result.events.some((item) => item.kind === 'watch_alert')).toBe(true);
    expect(result.changed).toContain(taskId);
    expect(alertOf(center.tasks.get(taskId))?.detail).toContain('模型请求、思考或输出');
  });

  it('心跳带着长命令时也按 3 分钟挂唤醒点：到点报警，不拖到长命令的时限', () => {
    const { center, taskId } = claimed();
    heartbeat(
      center,
      dispatcher,
      { taskId, sessionTracked: true, doing: '跑长命令', doingTimeoutMs: 10 * MIN },
      NOW,
    );
    expect(nextWatchDeadline(center, NOW)).toBe(NOW + 3 * MIN);
    expect(
      sweep(center, NOW + 3 * MIN).events.filter((item) => item.kind === 'watch_alert'),
    ).toHaveLength(0);
    expect(center.tasks.get(taskId)!.status).toBe('claimed');
    const alerted = sweep(center, NOW + 3 * MIN + 1);
    expect(center.tasks.get(taskId)!.status).toBe('claimed');
    expect(alertOf(center.tasks.get(taskId))?.kind).toBe('session_idle');
    expect(
      alerted.events.some((item) => item.kind === 'watch_alert' && item.text.includes('模型请求')),
    ).toBe(true);
    expect(alerted.changed).toContain(taskId);
  });

  it('生成类成员放到 5 分钟，到点也只报警', () => {
    expect(VIDEO_SESSION_IDLE_STUCK_MS).toBe(5 * MIN);
    const { center, taskId } = claimed('video');
    heartbeat(center, dispatcher, { taskId, sessionTracked: true }, NOW);
    expect(
      sweep(center, NOW + 3 * MIN + 1).events.some(
        (item) => item.kind === 'watch_alert' && item.text.includes('模型请求'),
      ),
    ).toBe(false);
    expect(center.tasks.get(taskId)!.status).toBe('claimed');
    const result = sweep(center, NOW + 5 * MIN + 1);
    expect(center.tasks.get(taskId)!.status).toBe('claimed');
    expect(result.events.some((item) => item.kind === 'watch_alert')).toBe(true);
    expect(alertOf(center.tasks.get(taskId))?.kind).toBe('session_idle');
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

// 覆盖：plugins/dispatch

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const noop = () => undefined;

interface SkipEntry {
  taskId: string;
  reason: string;
}

/** 一套派活环境：时钟跟着假定时器走，起过的会话、跳过的件、写出的日志都留在数组里。 */
function makeEnv(staggerMs?: number) {
  const logs: string[] = [];
  const now = () => Date.now();
  const center = createCenterService({ now });
  const started: string[] = [];
  const skipped: SkipEntry[] = [];
  const dispatcher = createCenterDispatcher({
    center: () => center,
    plan: () => ({ memberId: 'm', fallbacks: [] }),
    freeSlots: () => 10,
    limitOf: () => 10,
    runningSessionIds: () => new Set<string>(),
    newSessionId: (memberId: string, taskId: string) => `${taskId}-${memberId}-s`,
    prepareWorkspace: () => Promise.resolve({ cwd: 'D:/副本' }),
    start: (config: Record<string, unknown>) => {
      started.push(String(config['sessionId']));
    },
    prompt: noop,
    close: noop,
    collectChanges: () => Promise.resolve({ changedFiles: [] }),
    merge: () => Promise.resolve({ ok: true }),
    snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
    headOf: () => Promise.resolve('head-1'),
    paused: () => false,
    now,
    log: (line: string) => logs.push(line),
    recordSkipped: (entry: SkipEntry) => skipped.push(entry),
    ...(staggerMs === undefined ? {} : { staggerMs }),
  });
  const publish = (title: string, file: string): string => {
    const result = center.publish(scheduler, {
      dispatchNow: true,
      title,
      goal: '能用',
      repoPath: 'D:/仓库',
      writeScope: [file],
      steps: [`改 ${file}`],
      verify: '跑单测',
    });
    expect(result.error).toBe('');
    return result.task!.id;
  };
  return { dispatcher, started, skipped, logs, publish };
}

describe('自动派活错开起会话', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('一拍能起好几件时只起第一件，到点自己再跑一拍接着起第二件', async () => {
    vi.useFakeTimers();
    const env = makeEnv(20_000);
    const first = env.publish('甲', 'src/a.ts');
    const second = env.publish('乙', 'src/b.ts');
    env.publish('丙', 'src/c.ts');

    await env.dispatcher.tick();
    // 三件都有空位，但第一件起完就隔开，这一拍不再起第二件。
    expect(env.started).toEqual([`${first}-m-s`]);

    // 差一点没到间隔：还是只有第一件。
    await vi.advanceTimersByTimeAsync(19_999);
    expect(env.started).toEqual([`${first}-m-s`]);

    // 到点：错开定时器自己再跑一拍，接着起第二件。
    await vi.advanceTimersByTimeAsync(1);
    expect(env.started).toEqual([`${first}-m-s`, `${second}-m-s`]);
    // 没派成的那件和原因照实进表，界面看得到是错开、不是没人能接。
    expect(env.skipped).toContainEqual(
      expect.objectContaining({ taskId: second, reason: '错开起会话' }),
    );
  });

  it('错开的跳过不算停摆原因，也不反复报成停摆', async () => {
    vi.useFakeTimers();
    const env = makeEnv(60_000);
    const first = env.publish('甲', 'src/a.ts');
    const second = env.publish('乙', 'src/b.ts');

    await env.dispatcher.tick();
    expect(env.started).toEqual([`${first}-m-s`]);

    // 不到间隔又跑了几拍：每拍都只记「错开起会话」，不会攒出停摆。
    for (let i = 0; i < 5; i += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
      await env.dispatcher.tick();
    }
    expect(env.started).toEqual([`${first}-m-s`]);
    expect(env.logs).toContain(`任务中心：${second} 没派，错开起会话`);
    expect(env.logs.some((line) => line.includes('停摆'))).toBe(false);
    expect(env.dispatcher.stall()).toBeNull();
  });

  it('间隔传 0 时不拦：一拍三件全起', async () => {
    vi.useFakeTimers();
    const env = makeEnv(0);
    const ids = [
      env.publish('甲', 'src/a.ts'),
      env.publish('乙', 'src/b.ts'),
      env.publish('丙', 'src/c.ts'),
    ];

    await env.dispatcher.tick();
    expect(env.started).toEqual(ids.map((id) => `${id}-m-s`));
    expect(env.skipped).toHaveLength(0);
  });

  it('关停清掉错开定时器：stop 之后到点也不再起', async () => {
    vi.useFakeTimers();
    const env = makeEnv(20_000);
    const first = env.publish('甲', 'src/a.ts');
    env.publish('乙', 'src/b.ts');

    await env.dispatcher.tick();
    expect(env.started).toEqual([`${first}-m-s`]);

    env.dispatcher.stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(env.started).toEqual([`${first}-m-s`]);
  });
});

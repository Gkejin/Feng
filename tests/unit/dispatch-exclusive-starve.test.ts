import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const FENG = 'D:/repo/开源项目/Feng';
const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const HOOK = 'config/lint-staged.config.mjs';

function setup(nowFn: () => number = () => 1_000) {
  const center = createCenterService({ now: nowFn });
  const started: { config: Record<string, unknown> }[] = [];
  const skipped: { taskId: string; reason: string; at: number }[] = [];
  const dispatcher = createCenterDispatcher({
    // 一拍起多件的既有断言与错开无关，这里关掉错开。
    staggerMs: 0,
    center: () => center,
    plan: (request: { memberId?: string }) => ({ memberId: request.memberId ?? 'feng' }),
    freeSlots: () => 3,
    newSessionId: (memberId: string, taskId: string) => `${taskId}-${memberId}-${started.length}`,
    prepareWorkspace: (t: { id: string }) => Promise.resolve({ cwd: `D:/副本/${t.id}` }),
    start: (config: Record<string, unknown>) => started.push({ config }),
    close: () => undefined,
    prompt: () => undefined,
    collectChanges: () => Promise.resolve({ changedFiles: [] }),
    headOf: () => Promise.resolve('h'),
    snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
    limitOf: () => 3,
    paused: () => false,
    now: nowFn,
    recordSkipped: (entry: { taskId: string; reason: string; at: number }) => skipped.push(entry),
  });
  return { center, dispatcher, started, skipped };
}

function publish(
  env: ReturnType<typeof setup>,
  title: string,
  writeScope: string[],
  extra: Record<string, unknown> = {},
) {
  const result = env.center.publish(scheduler, {
    dispatchNow: true,
    title,
    goal: '能用',
    repoPath: FENG,
    writeScope,
    steps: ['改文件'],
    verify: '看结果',
    ...extra,
  });
  expect(result.error).toBe('');
  return result.task!.id;
}

describe('写钩子文件独占件的防饿死', () => {
  it('钩子文件件排队超过 30 分钟：新轻活不插队，在跑归零后钩子件被派起', async () => {
    const T0 = 1_000_000_000;
    let now = T0;
    const env = setup(() => now);
    publish(env, '普通件甲', ['src/a.ts']);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    publish(env, '普通件乙', ['src/b.ts']);
    now = T0 - 31 * 60_000;
    const hookId = publish(env, '改提交钩子', [HOOK]);
    now = T0;
    await env.dispatcher.tick();
    // 新轻活乙没起来，跳过原因写明在等钩子件、等了多久。
    expect(env.started).toHaveLength(1);
    expect(env.skipped.some((s) => s.reason === `等独占件：${hookId} 已等 31 分钟`)).toBe(true);
    // 在跑归零：钩子件自己不能被「等独占件」跳过，得真被派起。
    env.dispatcher.sessions.clear();
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(2);
    expect(String(env.started[1]!.config['sessionId'])).toContain(hookId);
  });

  it('钩子文件件排队没到 30 分钟：轻活照常先派', async () => {
    const T0 = 1_000_000_000;
    let now = T0;
    const env = setup(() => now);
    publish(env, '普通件甲', ['src/a.ts']);
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(1);
    const lightId = publish(env, '普通轻活', ['src/b.ts']);
    now = T0 - 10 * 60_000;
    publish(env, '改提交钩子', [HOOK]);
    now = T0;
    await env.dispatcher.tick();
    expect(env.started).toHaveLength(2);
    expect(String(env.started[1]!.config['sessionId'])).toContain(lightId);
    expect(env.skipped.some((s) => s.reason.includes('等独占件'))).toBe(false);
  });
});

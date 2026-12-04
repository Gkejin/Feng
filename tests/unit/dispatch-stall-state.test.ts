import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const STATE_EVENT = 'dispatch/state';
const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** 派活规则服务：不给就谁都接不了（进停摆），要解除时换成能给方案的那份。 */
interface Rules {
  get(): { members: unknown[] };
  plan(): { memberId: string; model: string } | null;
}

/**
 * 真插件的假外壳：任务中心是真的，「派活规则服务」可以中途换成能给方案的那份，
 * 插件的 30 秒定时器被留下来，由测试一拍一拍地手动走。
 */
async function harness() {
  const dataDir = mkdtempSync(join(tmpdir(), 'feng-dispatch-stall-state-'));
  const listeners = new Map<string, Listener[]>();
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const center = createCenterService({ now: () => Date.now() });
  let rules: Rules | null = null;
  let beat: (() => void) | null = null;
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>) {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () =>
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    // 只读的活不备工作副本：文件的活只给最少的几个口子，起不来会话也照旧算派过一件。
    fs: () => ({ exists: () => Promise.resolve(false), readText: () => Promise.resolve('') }),
    'settings:service': { all: () => ({ values: {} }) },
    'task-board:center': center,
    get 'dispatch-rules:service'() {
      return rules;
    },
  };
  await applyDispatch(ctx, {
    dataDir,
    pluginDir: dataDir,
    timer: {
      setInterval: (run: () => void) => {
        beat = run;
        return { dispose: () => undefined };
      },
    },
  });
  return {
    center,
    events,
    setRules(next: Rules | null) {
      rules = next;
    },
    /** 走一拍（插件里每 30 秒那一拍），再把这一拍排着的异步活跑完。 */
    async tick() {
      beat?.();
      for (let turn = 0; turn < 12; turn += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    },
    /** 发出去的派活状态，按顺序。 */
    states() {
      return events
        .filter((item) => item.event === STATE_EVENT)
        .map((item) => record(item.payload['state']));
    },
    dispose() {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function publish(env: Awaited<ReturnType<typeof harness>>) {
  const result = env.center.publish(scheduler, {
    title: '改甲',
    goal: '甲能用',
    repoPath: '',
    readOnly: true,
    steps: ['改 src/a.ts'],
    verify: '跑单测',
  });
  expect(result.error).toBe('');
  return result.task!.id;
}

const ruleService: Rules = {
  get: () => ({ members: [] }),
  plan: () => ({ memberId: 'feng', model: 'm-main' }),
};

describe('派活状态带停摆', () => {
  it('进停摆后发出的状态带 stall.reason，停摆没变不再发，解除后发一次且 stall 为 null', async () => {
    const env = await harness();
    try {
      publish(env);
      // 连着三轮有件却一件没派出：进停摆。
      await env.tick();
      await env.tick();
      await env.tick();
      const entered = env.states();
      const stalled = entered.filter((state) => state['stall'] !== null);
      expect(stalled).toHaveLength(1);
      expect(stalled[0]!['stall']).toMatchObject({ reason: '没成员能接' });
      expect(typeof record(stalled[0]!['stall'])['since']).toBe('number');

      // 还卡着的下一轮：停摆没变，不再多发一次状态。
      const before = env.states().length;
      await env.tick();
      expect(env.states()).toHaveLength(before);

      // 能给方案了，派出一件：停摆解除，再发一次状态，stall 回到 null。
      env.setRules(ruleService);
      const stalledAt = env.states().indexOf(stalled[0]!);
      await env.tick();
      const after = env.states();
      expect(after.length).toBeGreaterThan(stalledAt + 1);
      expect(after[after.length - 1]!['stall']).toBeNull();
      expect(after.slice(stalledAt + 1).some((state) => state['stall'] === null)).toBe(true);
    } finally {
      env.dispose();
    }
  });
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

/**
 * 派活起成员会话前先过内存闸门：按 os.freemem() 留 1.5GB 给系统、每个会话按 0.6GB 算还剩几个空位，
 * 算出来是 0 就一件都不派（跳过原因是 slot_full），停摆就一直解除不了，
 * 用例随机挂在「解除后 stall 回到 null」（2026-12-06 查到：三次里挂一次，挂的那次可用内存 1.78GB）。
 * 这里把可用内存固定成够起好几件的量，用例只看停摆进出，不看当时机器剩多少内存。
 */
// 插件经 process.getBuiltinModule 取 node:os，Windows 上还另起 PowerShell 读 GlobalMemoryStatusEx，
// mock node:os 拦不住（以前这么写，固定 8GB 从没生效过，忙机上照样随机挂、单跑也会卡在 PowerShell 上超时）：
// 直接把读可用内存的那个模块换掉（2026-12-15）。
vi.mock('../../plugins/dispatch/available-memory.mjs', () => ({
  availableMemoryBytes: () => 8 * 1024 ** 3,
  clearAvailableMemoryCache: () => undefined,
}));

/**
 * 环境变量隔离：别的用例（member-launch-entry）会改 FENG_PLUGINS_ROOT，它决定成员入口往哪找。
 * 本文件按「没设」的源码相对路径跑：进来先清掉，跑完还原，不吃别的用例留下的值、也不留给后面的用例。
 */
const savedPluginsRoot = process.env['FENG_PLUGINS_ROOT'];
delete process.env['FENG_PLUGINS_ROOT'];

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
 * 派活这一拍由任务中心状态帧推着走（插件不再挂周期定时器），用例一帧一帧地推。
 */
async function harness() {
  const dataDir = mkdtempSync(join(tmpdir(), 'feng-dispatch-stall-state-'));
  const listeners = new Map<string, Listener[]>();
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const center = createCenterService({ now: () => Date.now() });
  let rules: Rules | null = null;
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
  await applyDispatch(ctx, { dataDir, pluginDir: dataDir });
  return {
    center,
    events,
    setRules(next: Rules | null) {
      rules = next;
    },
    /** 走一拍：推一次任务中心状态（派活这一拍由状态帧推着走），再把排着的异步活跑完。 */
    async tick() {
      const emit = ctx['emit'];
      if (typeof emit === 'function') {
        (emit as (event: string, payload: Record<string, unknown>) => void)('task-board/state', {
          type: 'task-board/state',
          pluginId: 'task-board',
          state: { center: center.view(), tasks: [] },
        });
      }
      // 让派活这一拍的异步活跑完：用 setImmediate 让出，不用 setTimeout(0)。
      // Windows 上 setTimeout(0) 一次要等一个定时器刻度（约 15 毫秒），40 次就是 0.6 秒，
      // 一条用例六七拍就 3.6 秒多，机器一忙就过 5 秒超时（2026-12-15 单跑也挂过）。
      for (let turn = 0; turn < 40; turn += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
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
      if (savedPluginsRoot === undefined) delete process.env['FENG_PLUGINS_ROOT'];
      else process.env['FENG_PLUGINS_ROOT'] = savedPluginsRoot;
    },
  };
}

function publish(env: Awaited<ReturnType<typeof harness>>, extra: Record<string, unknown> = {}) {
  const result = env.center.publish(scheduler, {
    dispatchNow: true,
    title: '改甲',
    goal: '甲能用',
    repoPath: '',
    readOnly: true,
    steps: ['改 src/a.ts'],
    verify: '跑单测',
    ...extra,
  });
  expect(result.error).toBe('');
  return result.task!.id;
}

/** 发出去的插件日志行（派活经 plugin/log 报「没派」「停摆」这些）。 */
function logsOf(env: Awaited<ReturnType<typeof harness>>): string[] {
  return env.events
    .filter((item) => item.event === 'plugin/log')
    .map((item) => (typeof item.payload['message'] === 'string' ? item.payload['message'] : ''));
}

const ruleService: Rules = {
  get: () => ({ members: [] }),
  plan: () => ({ memberId: 'feng', model: 'm-main' }),
};

describe('派活状态带停摆', () => {
  it('进停摆后发出的状态带 stall.reason，停摆没变不重新记一段，解除后 stall 回到 null', async () => {
    const env = await harness();
    try {
      publish(env);
      // 连着三轮有件却一件没派出：进停摆。
      await env.tick();
      await env.tick();
      await env.tick();
      const stalled = env.states().filter((state) => state['stall'] !== null);
      expect(stalled.length).toBeGreaterThan(0);
      expect(stalled[0]!['stall']).toMatchObject({ reason: '没成员能接' });
      expect(typeof record(stalled[0]!['stall'])['since']).toBe('number');

      // 还卡着的下一轮：停摆没变，报出来的还是同一段，不重新起一段。
      const since = record(stalled[0]!['stall'])['since'];
      await env.tick();
      const later = env.states().filter((state) => state['stall'] !== null);
      expect(later.every((state) => record(state['stall'])['since'] === since)).toBe(true);

      // 能给方案了，派出一件：停摆解除，后面报出来的状态 stall 回到 null。
      env.setRules(ruleService);
      await env.tick();
      await env.tick();
      const after = env.states();
      expect(after[after.length - 1]!['stall']).toBeNull();
      expect(after.filter((state) => state['stall'] === null).length).toBeGreaterThan(0);
    } finally {
      env.dispose();
    }
  });

  it('只有点名风的件：不判停摆，只记一句交给派满风，不重复刷', async () => {
    const env = await harness();
    try {
      // 点名风的件：自动派不接，交给派满风，不算「有件却没派出」。
      const id = publish(env, { pinnedMember: 'feng' });
      for (let turn = 0; turn < 5; turn += 1) await env.tick();

      expect(env.states().every((state) => state['stall'] === null)).toBe(true);
      expect(logsOf(env).filter((line) => line.includes('停摆'))).toHaveLength(0);

      // 跳过表里有一条，说明为什么没派；日志只记一句，后面几拍不再刷。
      const states = env.states();
      expect(states.length).toBeGreaterThan(0);
      const skipped = (states[states.length - 1]!['skipped'] ?? []) as unknown[];
      const mine = skipped.filter((entry) => record(entry)['taskId'] === id);
      expect(mine).toHaveLength(1);
      expect(record(mine[0])['reason']).toBe('交给派满风');
      const handed = logsOf(env).filter((line) => line.includes('交给派满风'));
      expect(handed).toHaveLength(1);
      expect(handed[0]).toContain(id);
    } finally {
      env.dispose();
    }
  });

  it('点名风的件和真没人能接的件同时在排：照旧停摆，原因不是交给派满风', async () => {
    const env = await harness();
    try {
      publish(env, { pinnedMember: 'feng' });
      publish(env, { title: '改乙', goal: '乙能用' });
      await env.tick();
      await env.tick();
      await env.tick();
      const stalled = env.states().filter((state) => state['stall'] !== null);
      expect(stalled.length).toBeGreaterThan(0);
      expect(record(stalled[0]!['stall'])['reason']).toBe('没成员能接');
    } finally {
      env.dispose();
    }
  });
});

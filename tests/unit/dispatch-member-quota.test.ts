// 覆盖：派活插件成员额度触限识别、恢复时刻、冷却放行与 dispatch_task 回执
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

import {
  createDispatchState,
  memberCooldownIds,
  memberCooldownOf,
  setMemberCooldown,
} from '../../plugins/dispatch/state.mjs';

const quotaUrl = new URL('../../plugins/dispatch/server/member-quota.mjs', import.meta.url).href;
const { quotaExhaustionOf, quotaFailureText } = (await import(quotaUrl)) as {
  quotaExhaustionOf: (text: string, now: number) => { exhausted: boolean; resetAt?: number };
  quotaFailureText: (label: string, resetAt?: number, now?: number) => string;
};

const BASE = new Date(2026, 11, 11, 12, 0, 0).getTime();
const RESET = BASE + 49 * 60 * 60_000 + 11 * 60_000 + 18_000;
type Rpc = Record<string, unknown>;
type Listener = (payload: Rpc) => void | Promise<void>;
const tempDirs: string[] = [];
const flush = async () => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
};
/** 把一次派活收尾当作真的驱动帧：member/update 先送额度原文，member/attention 再送完成帧（body 固定「第 N 轮完成。」）。 */
async function sendRealDriverTurn(
  send: (event: string, payload: Rpc) => Promise<void>,
  sessionId: string,
  memberId: string,
  round: number,
  lastReply: string,
): Promise<void> {
  await send('member/update', {
    type: 'member/update',
    memberId,
    sessionId,
    round,
    kind: 'message',
    text: lastReply,
  });
  await send('member/attention', {
    type: 'member/attention',
    reason: 'completed',
    sessionId,
    memberId,
    round,
    title: '成员已完成',
    body: `第 ${round} 轮完成。`,
    taskComplete: true,
    // 真驱动 projectUpdate 记下本轮末句，finishTurn 放进完成帧的 lastReply；收尾层从它认触限。
    lastReply,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(BASE);
});
afterEach(() => {
  vi.useRealTimers();
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const AGY_LIMIT =
  '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 49h11m18s.';

describe('成员最后一句的额度触限认法', () => {
  const cases: [string, string, boolean][] = [
    ['Antigravity', AGY_LIMIT, true],
    ['Claude', "You've hit your session limit · resets 3:45pm", false],
    ['Codex', 'Rate limit exceeded for your current account. Retry after 5 minutes.', false],
    ['Gemini', 'Resource has been exhausted (check your quota).', false],
    ['中文', '额度已用完，请稍后再试', false],
  ];
  it.each(cases)('%s 触限说法认得出', (_name, text, hasReset) => {
    const found = quotaExhaustionOf(text, BASE);
    expect(found.exhausted).toBe(true);
    expect(found.resetAt !== undefined).toBe(hasReset);
  });

  it('Antigravity 的 Resets in 按收到时刻算出恢复的具体钟点', () => {
    const found = quotaExhaustionOf(AGY_LIMIT, BASE);
    expect(found.resetAt).toBe(RESET);
    expect(quotaFailureText('Antigravity', found.resetAt, BASE)).toBe(
      'Antigravity额度用完，约 12月13日 13:11 恢复',
    );
    expect(quotaFailureText('Antigravity', undefined, BASE)).toBe(
      'Antigravity额度用完，额度恢复前',
    );
  });

  it('普通回复提到 quota 或额度不算触限', () => {
    expect(quotaExhaustionOf('这套系统的 quota 机制怎么设计？', BASE)).toEqual({
      exhausted: false,
    });
    expect(quotaExhaustionOf('额度快用完了吗？', BASE)).toEqual({ exhausted: false });
  });

  it('状态：做完的正常交回即使引用额度原文也不算触限；状态：没做完照算', () => {
    const done =
      '状态：做完\n提交号：abc1234\n说明里引用一句 Individual quota reached. Resets in 2h 作为诊断。';
    expect(quotaExhaustionOf(done, BASE)).toEqual({ exhausted: false });
    const notDone = '状态：没做完：额度不够\nIndividual quota reached. Resets in 2h.';
    expect(quotaExhaustionOf(notDone, BASE).exhausted).toBe(true);
  });
});

describe('恢复前不派、恢复后照常派（成员冷却状态）', () => {
  it('冷却期间成员挂着原因和时刻，到点自动放行', () => {
    const state = createDispatchState() as Record<string, unknown>;
    expect(memberCooldownOf(state, 'antigravity', BASE)).toBeNull();
    setMemberCooldown(
      state,
      'antigravity',
      'Antigravity额度用完，约 12月13日 13:11 恢复',
      RESET,
      BASE,
    );
    expect(memberCooldownOf(state, 'antigravity', BASE)).toMatchObject({
      reason: 'Antigravity额度用完，约 12月13日 13:11 恢复',
      until: RESET,
    });
    expect(memberCooldownOf(state, 'antigravity', RESET)).toBeNull();
    expect(memberCooldownOf(state, 'antigravity', RESET + 1)).toBeNull();
  });

  it('冷却名单到点自动少掉这个人', () => {
    const state = createDispatchState() as Record<string, unknown>;
    expect(memberCooldownIds(state, BASE)).toEqual([]);
    setMemberCooldown(state, 'antigravity', '额度用完', RESET, BASE);
    setMemberCooldown(state, 'claude', '额度用完', undefined, BASE);
    expect(memberCooldownIds(state, BASE).sort()).toEqual(['antigravity', 'claude']);
    expect(memberCooldownIds(state, RESET + 1)).toEqual(['claude']);
  });
});

async function makeHarness(dataDirOverride?: string) {
  const listeners = new Map<string, Listener[]>();
  const events: { event: string; payload: Rpc }[] = [];
  const center = createCenterService({ now: () => BASE });
  const dataDir = dataDirOverride ?? mkdtempSync(join(tmpdir(), 'feng-member-quota-'));
  if (dataDirOverride === undefined) tempDirs.push(dataDir);
  const ctx: Rpc = {
    emit(event: string, payload: Rpc): void {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener): () => void {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () =>
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
    },
    effect(run: () => (() => void) | void): () => void {
      run();
      return () => undefined;
    },
    // 冷却随插件数据目录落盘：读写走真文件系统，重启重建时照它读回。
    fs: () => ({
      exists: (path: string) => {
        try {
          readFileSync(path, 'utf8');
          return true;
        } catch {
          return false;
        }
      },
      readText: (path: string) => readFileSync(path, 'utf8'),
      writeText: (path: string, text: string) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text, 'utf8');
      },
      writeTextAtomic: (path: string, text: string) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text, 'utf8');
      },
    }),
    'settings:service': { all: () => ({ values: {} }) },
    'task-board:center': center,
  };
  const resources = {
    dataDir,
    pluginDir: '/plugins/dispatch',
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: () => ({ dispose: () => undefined }),
      clearTimeout: () => undefined,
    },
  };
  const url = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
  const { default: apply } = (await import(url)) as {
    default: (c: unknown, r: unknown) => Promise<unknown>;
  };
  await apply(ctx, resources);
  const send = async (event: string, payload: Rpc) => {
    for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
    await flush();
  };
  const state = (): Rpc => {
    const raw = events.filter((item) => item.event === 'dispatch/state').at(-1)?.payload['state'];
    return raw !== null && typeof raw === 'object' ? (raw as Rpc) : {};
  };
  return {
    center,
    state,
    dataDir,
    events,
    send,
    prepublish(taskId: string) {
      const result = center.act(
        'publish',
        { role: 'scheduler' },
        {
          dispatchNow: true,
          id: taskId,
          title: '复审',
          goal: '复审改动',
          steps: ['复审'],
          verify: '看完代码',
          writeScope: ['*'],
          taskType: '功能',
        },
      );
      expect(result.ok).toBe(true);
    },
    async dispatch(taskId: string) {
      await send('dispatch/command', {
        op: 'dispatch',
        taskId,
        sessionId: 'm9-' + taskId,
        memberId: 'antigravity',
        title: '复审任务',
        text: '审查这份改动',
      });
    },
    task(taskId: string): Rpc | undefined {
      return center.view().tasks.find((item) => item.id === taskId) as Rpc | undefined;
    },
    failures(): Rpc[] {
      const rows = state()['dispatchFailures'];
      return Array.isArray(rows) ? (rows as Rpc[]) : [];
    },
  };
}

describe('触限那件不记成完成待验收', () => {
  it('最后一句报额度用完：件回队列、回执带人话原因、成员挂冷却', async () => {
    const h = await makeHarness();
    h.prepublish('t2164');
    await h.dispatch('t2164');
    expect(['doing', 'claimed']).toContain(h.task('t2164')?.['status']);

    // 走真的驱动帧形状：额度原文是 member/update 的成员末句，完成帧 body 固定「第 1 轮完成。」。
    await sendRealDriverTurn(h.send, 'm9-t2164', 'antigravity', 1, AGY_LIMIT);

    expect(['open', 'queued']).toContain(h.task('t2164')?.['status']);
    const failures = h.failures().filter((item) => item['taskId'] === 't2164');
    expect(failures.at(-1)?.['reason']).toContain('额度用完，约 12月13日 13:11 恢复');
    const cooldowns = h.state()['memberCooldowns'] as Rpc;
    expect(cooldowns['antigravity']).toMatchObject({
      reason: 'antigravity额度用完，约 12月13日 13:11 恢复',
      until: RESET,
    });
    // 失败原因和冷却已写进派活状态，回执和界面据此看得到原因与恢复时刻。
    expect(JSON.stringify(h.state()['memberCooldowns'])).toContain('12月13日 13:11');
  });

  it('重启后冷却还在；过了恢复时刻的读回时丢掉', async () => {
    const first = await makeHarness();
    first.prepublish('t2166');
    await first.dispatch('t2166');
    await sendRealDriverTurn(first.send, 'm9-t2166', 'antigravity', 1, AGY_LIMIT);
    expect((first.state()['memberCooldowns'] as Rpc)['antigravity']).toMatchObject({
      until: RESET,
    });

    // 模拟重启：同一份数据目录重新建派活状态、从盘上读回冷却。
    const second = await makeHarness(first.dataDir);
    const reloaded = (second.state()['memberCooldowns'] as Rpc)['antigravity'] as Rpc | undefined;
    expect(reloaded).toMatchObject({
      reason: 'antigravity额度用完，约 12月13日 13:11 恢复',
      until: RESET,
    });

    // 恢复时刻已过：读回时当场丢掉，旧件不再被挡。
    vi.setSystemTime(RESET + 1);
    const third = await makeHarness(first.dataDir);
    expect((third.state()['memberCooldowns'] as Rpc)['antigravity']).toBeUndefined();
  });

  it('普通完成照旧交回等验收，不挂冷却', async () => {
    const h = await makeHarness();
    h.prepublish('t2165');
    await h.dispatch('t2165');
    await sendRealDriverTurn(
      h.send,
      'm9-t2165',
      'antigravity',
      1,
      '已完成：改好了三处，跑了单测。',
    );
    expect(['submitted', 'accepted', 'done']).toContain(h.task('t2165')?.['status']);
    const cooldowns = h.state()['memberCooldowns'] as Rpc;
    expect(cooldowns['antigravity']).toBeUndefined();
  });

  it('状态：做完开头、引用额度原文的交回不挂冷却、照常转待验收', async () => {
    const h = await makeHarness();
    h.prepublish('t2167');
    await h.dispatch('t2167');
    await sendRealDriverTurn(
      h.send,
      'm9-t2167',
      'antigravity',
      1,
      '状态：做完\n提交号：abc1234\n诊断里引用 Individual quota reached. Resets in 2h。',
    );
    expect(['submitted', 'accepted', 'done']).toContain(h.task('t2167')?.['status']);
    expect((h.state()['memberCooldowns'] as Rpc)['antigravity']).toBeUndefined();
  });
});

/** 真的接线处如何把冷却状态喂给挑人闸门：生产路径由 index.mjs 传这两个函数。 */
async function makeWiredPicker(env: { now: number }, state: Rpc) {
  const { wireCenterDispatcher } = (await import(
    new URL('../../plugins/dispatch/center-wiring.mjs', import.meta.url).href
  )) as { wireCenterDispatcher: (deps: Rpc) => Rpc };
  const center = createCenterService({ now: () => env.now });
  const started: string[] = [];
  const skipped: Rpc[] = [];
  const dispatcher = wireCenterDispatcher({
    ctx: { 'task-board:center': center },
    resources: {},
    startAndPrompt: (config: Rpc) => {
      started.push(String(config['memberId']));
    },
    emitAcp: () => undefined,
    emitWorktree: () => undefined,
    prepareWorkspace: () => Promise.resolve({ cwd: 'D:/副本', built: false }),
    dispatchRulesService: () => ({
      get: () => ({
        members: [],
        defaultMemberOrder: [],
        limits: { totalMaxConcurrent: 8 },
      }),
      preflight: () => ({
        ok: true,
        plan: { memberId: 'antigravity', fallbacks: [] },
        blockers: [],
        problems: [],
      }),
    }),
    runningCountsByMember: () => ({}),
    limitOf: () => 1,
    duty: () => ({}),
    resting: () => false,
    labelOf: (id: string) => id,
    paused: () => false,
    freemem: () => 8 * 1024 ** 3,
    now: () => env.now,
    log: () => undefined,
    memberCooldownIds: () => memberCooldownIds(state, env.now),
    memberCooldownOf: (id: string) => memberCooldownOf(state, id, env.now),
    recordSkipped: (entry: Rpc) => skipped.push(entry),
  });
  const publish = () => {
    const result = center.publish(
      { role: 'scheduler' },
      {
        dispatchNow: true,
        title: '复审',
        goal: '复审改动',
        repoPath: '',
        writeScope: [],
        readOnly: true,
        steps: ['复审'],
        verify: '看结果',
        pinnedMember: 'antigravity',
      },
    );
    expect(result.error).toBe('');
    return String(result.task!.id);
  };
  const tick = dispatcher['tick'] as () => Promise<void>;
  return { center, tick, publish, started, skipped };
}

describe('恢复前点名这位的件留在队里', () => {
  it('恢复前不派并写明人话原因，恢复后照常派', async () => {
    const coolingState = createDispatchState() as Record<string, unknown>;
    setMemberCooldown(
      coolingState,
      'antigravity',
      'Antigravity额度用完，约 12月13日 13:11 恢复',
      RESET,
      BASE,
    );
    expect(memberCooldownIds(coolingState, BASE)).toEqual(['antigravity']);

    const wired = await makeWiredPicker({ now: BASE }, coolingState);
    const taskId = wired.publish();
    await wired.tick();
    expect(wired.started).toEqual([]);
    expect(wired.skipped).toHaveLength(1);
    expect(wired.skipped[0]).toMatchObject({
      taskId,
      reason: '额度用完',
      code: 'slot_full',
      quotaResetAt: RESET,
    });
    expect(String(wired.skipped[0]?.['detail'])).toContain(
      'Antigravity额度用完，约 12月13日 13:11 恢复',
    );
    expect(wired.center.view().tasks.find((task) => task.id === taskId)?.status).toBe('open');

    const after = await makeWiredPicker({ now: RESET + 1 }, coolingState);
    const laterId = after.publish();
    await after.tick();
    expect(after.started).toEqual(['antigravity']);
    expect(after.skipped).toEqual([]);
    expect(after.center.view().tasks.find((task) => task.id === laterId)?.status).not.toBe('open');
  });
});

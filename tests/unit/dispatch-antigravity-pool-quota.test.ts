// 覆盖：dispatch
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
// @ts-expect-error 模块是 .mjs，没有声明文件
import * as healthApiModule from '../../plugins/dispatch/server/members-health.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const NOTICE_EVENT = 'dispatch/notice';
const STATE_EVENT = 'dispatch/state';
const ACP_STATE_EVENT = 'acp/state';
const COMMAND_EVENT = 'dispatch/command';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface DispatchRecord {
  readonly taskId: string;
  readonly memberId: string;
  readonly reason: string;
  readonly queued: boolean;
}

interface DispatchState {
  readonly runningSessions: { readonly sessionId: string; readonly memberId: string }[];
  readonly dispatchRecords: DispatchRecord[];
  readonly deferredTaskIds: string[];
}

interface Notice {
  readonly kind: string;
  readonly message: string;
  readonly taskId?: string;
}

interface Harness {
  readonly center: ReturnType<typeof createCenterService>;
  dispatch(payload: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  state(): DispatchState;
  notices(): Notice[];
}

async function makeHarness(dataDir: string): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const states: DispatchState[] = [];
  const notices: Notice[] = [];
  const center = createCenterService({ now: () => 1_000 });
  const latest = (): DispatchState =>
    states[states.length - 1] ?? {
      runningSessions: [],
      dispatchRecords: [],
      deferredTaskIds: [],
    };
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (
        event === STATE_EVENT &&
        typeof payload['state'] === 'object' &&
        payload['state'] !== null
      ) {
        states.push(payload['state'] as DispatchState);
      }
      if (event === NOTICE_EVENT) notices.push(payload as unknown as Notice);
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), handler]);
      return () => {
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((item) => item !== handler),
        );
      };
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    'task-board:center': center,
  };
  const resources = {
    dataDir,
    pluginDir: '/plugins/dispatch',
    sessionProbeTimeoutMs: 60 * 60_000,
    timer: {
      setInterval() {
        return { dispose: () => undefined };
      },
      setTimeout() {
        return { dispose: () => undefined };
      },
    },
  };
  await applyDispatch(ctx, resources);
  return {
    center,
    async dispatch(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    state: latest,
    notices: () => notices,
  };
}

/** 一份额度窗口数据：在数据目录里先写好，插件装载时读回。 */
function seedQuotaWindows(dataDir: string, data: unknown): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, '额度窗口.json'), JSON.stringify(data), 'utf8');
}

const T0 = 1_765_000_000_000;

/** 视图里某个成员任一账号任一档是否记着用完。 */
function hasExhausted(rows: unknown): boolean {
  if (typeof rows !== 'object' || rows === null) return false;
  return Object.values(rows as Record<string, unknown>).some((account) => {
    if (typeof account !== 'object' || account === null) return false;
    return Object.values(account as Record<string, unknown>).some((win) => {
      if (typeof win !== 'object' || win === null) return false;
      return (win as Record<string, unknown>)['exhausted'] === true;
    });
  });
}

/** 测试自己建的临时目录，收尾时删掉，不放用户盘上散落。 */
const root = mkdtempSync(join(tmpdir(), 'feng-dispatch-antigravity-pool-quota-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('Antigravity 两个额度池各记各的：Claude 池用完不挡谷歌池', () => {
  it('Claude 模型的额度失败记到 antigravity-claude 名下，不记到 antigravity', () => {
    const healthApi = healthApiModule as unknown as {
      createMembersHealth: (shared: unknown) => {
        recordQuotaFailure: (failure: Record<string, unknown>, title: string) => void;
      };
      quotaView: (now?: number) => Record<string, unknown>;
    };
    const dataDir = mkdtempSync(join(root, 'health-'));
    const shared = {
      pluginDataDir: dataDir,
      state: {
        memberQuota: {
          members: { antigravity: {}, 'antigravity-claude': {} },
          duty: {},
          deferredDispatches: new Map(),
          runningSessions: [],
        },
      },
      ctx: {},
      resources: {},
      notices: { emitNotice: () => undefined },
      drainDeferred: () => undefined,
      emitState: () => undefined,
      limitOf: () => 2,
      restingUntil: () => null,
      registry: () => null,
      fengModelLaunch: () => null,
    };
    const health = healthApi.createMembersHealth(shared);
    // 派的是 antigravity，但会话用的是 Claude 模型：耗尽的是 Claude 池。
    health.recordQuotaFailure(
      {
        memberId: 'antigravity',
        model: 'claude-sonnet-5-5',
        kind: 'quota',
        message: 'You have reached your limit. Resets in 8h30m.',
      },
      '改这张卡',
    );

    const view = healthApi.quotaView(Date.now());
    // 谷歌池这一名下没有用完的窗口：Claude 池的耗尽不记到 antigravity 上。
    expect(hasExhausted(view['antigravity'])).toBe(false);
    // 耗尽记在 Claude 池那一位的名下。
    expect(hasExhausted(view['antigravity-claude'])).toBe(true);

    rmSync(dataDir, { recursive: true, force: true });
  });

  it('Claude 池名下的旧窗口：派给 antigravity 照常起会话，派给 antigravity-claude 被挡并写明原因', async () => {
    const dataDir = mkdtempSync(join(root, 'dispatch-'));
    // 只给 antigravity-claude 记一条还没到重置时刻的耗尽窗口（重置时刻取未来，现算 exhausted 才为真）。
    const resetAt = Date.now() + 8 * 60 * 60_000;
    seedQuotaWindows(dataDir, {
      'antigravity-claude': {
        unknown: {
          five_hour: {
            resetAt,
            source: 'auto_error',
            observedAt: T0,
            remainingPercent: null,
            exhaustedAt: T0,
          },
        },
      },
    });
    expect(existsSync(join(dataDir, '额度窗口.json'))).toBe(true);
    const harness = await makeHarness(dataDir);

    // 派给谷歌池那一位：没被 Claude 池的额度挡，照常起会话。
    const googleTaskId = 'mcp-pool-google';
    await harness.dispatch({
      taskId: googleTaskId,
      sessionId: 'm9-google',
      memberId: 'antigravity',
      title: '查这张卡',
      text: '把这张卡查清楚',
      readOnly: true,
      verify: '看一眼结果',
    });
    await harness.emit(ACP_STATE_EVENT, {
      sessionId: 'm9-google',
      memberId: 'antigravity',
      status: 'running',
    });
    expect(harness.state().runningSessions.map((item) => item.memberId)).toContain('antigravity');
    expect(harness.state().deferredTaskIds).not.toContain(googleTaskId);

    // 派给 Claude 池那一位：被额度闸门挡下、留在待派里、原因写明额度。
    const claudeTaskId = 'mcp-pool-claude';
    await harness.dispatch({
      taskId: claudeTaskId,
      sessionId: 'm9-claude',
      memberId: 'antigravity-claude',
      title: '改这张卡',
      text: '把这张卡改好',
      readOnly: true,
      verify: '看一眼结果',
    });
    expect(harness.state().runningSessions.map((item) => item.memberId)).not.toContain(
      'antigravity-claude',
    );
    expect(harness.state().deferredTaskIds).toContain(claudeTaskId);
    const record = harness.state().dispatchRecords.find((item) => item.taskId === claudeTaskId);
    expect(record?.queued).toBe(true);
    expect(String(record?.reason)).toContain('额度');
    const notice = harness.notices().find((item) => item.taskId === claudeTaskId);
    expect(notice?.kind).toBe('quota_blocked');
    expect(String(notice?.message)).toContain('额度');

    rmSync(dataDir, { recursive: true, force: true });
  });
});

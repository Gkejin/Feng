import { describe, expect, it, vi } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ACP_STATE_EVENT = 'acp/state';
const ACP_PAUSE_EVENT = 'acp/pause';
const NOTICE_EVENT = 'dispatch/notice';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface Notice {
  readonly kind: string;
  readonly message: string;
}

interface Harness {
  renews(): number;
  tick(): void;
  dispatch(payload: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  notices(): Notice[];
}

async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const noticeLog: Notice[] = [];
  let tick: (() => void) | null = null;
  const center = createCenterService({ now: () => 1_000 });
  const renew = vi.spyOn(center, 'renew');
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (event === NOTICE_EVENT) {
        noticeLog.push({
          kind: String(payload['kind']),
          message: String(payload['message']),
        });
      }
      for (const handler of [...(listeners.get(event) ?? [])]) {
        void handler(payload);
      }
    },
    on(event: string, handler: Listener) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          current.filter((item) => item !== handler),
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
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: {
      setInterval(callback: () => void) {
        tick = callback;
        return { dispose: () => undefined };
      },
    },
  };
  await applyDispatch(ctx, resources);
  return {
    renews: () => renew.mock.calls.length,
    tick() {
      tick?.();
    },
    async dispatch(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) {
        await handler(payload);
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    notices: () => noticeLog,
  };
}

/** 把时钟往后拨 offsetMs 再跑一拍，跑完拨回来。 */
function tickAt(harness: Harness, offsetMs: number): void {
  const base = Date.now();
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(base + offsetMs);
  try {
    harness.tick();
  } finally {
    nowSpy.mockRestore();
  }
}

describe('会话没回帧，不再续租的提示说大白话', () => {
  it('派出满 10 分钟一帧都没回：提示说清按失联收回重排，不带「回帧」「续租」', async () => {
    const harness = await makeHarness();
    await harness.dispatch({
      taskId: 'no-frame',
      sessionId: 'm9-no-frame',
      memberId: 'marvis',
      title: '把说明书改好',
      text: '把说明书改好',
    });
    // 暂停派活：这一拍只管续租，不让任务中心自己把件重新派出去。
    await harness.emit(ACP_PAUSE_EVENT, { paused: true });

    tickAt(harness, 11 * 60_000);

    expect(harness.renews()).toBe(0);
    const notice = harness.notices().find((item) => item.kind === 'center_renew_skipped');
    expect(notice?.message).toBe(
      '「把说明书改好」派出去 10 分钟一点动静都没有，先不等了，任务中心会按失联收回重排',
    );
    expect(notice?.message).not.toContain('回帧');
    expect(notice?.message).not.toContain('续租');
  });

  it('收到过回帧的：照常续租，不弹这条提示', async () => {
    const harness = await makeHarness();
    await harness.dispatch({
      taskId: 'framed',
      sessionId: 'm9-framed',
      memberId: 'marvis',
      title: '任务 framed',
      text: '把 framed 改好',
    });
    await harness.emit(ACP_STATE_EVENT, {
      sessionId: 'm9-framed',
      memberId: 'marvis',
      status: 'running',
    });
    await harness.emit(ACP_PAUSE_EVENT, { paused: true });

    tickAt(harness, 11 * 60_000);

    expect(harness.renews()).toBe(1);
    expect(harness.notices().filter((item) => item.kind === 'center_renew_skipped')).toHaveLength(
      0,
    );
  });
});

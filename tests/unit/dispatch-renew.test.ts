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
const BOARD_STATE_EVENT = 'task-board/state';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface Notice {
  readonly kind: string;
  readonly message: string;
}

interface Harness {
  renews(): number;
  intervals(): number;
  scan(): void;
  dispatch(payload: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  notices(): Notice[];
}

async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const noticeLog: Notice[] = [];
  let scan: (() => void) | null = null;
  let intervals = 0;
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
    // 探活窗口放到一小时：这组用例只看续租，不让问活那条定时器抢走这一拍。
    sessionProbeTimeoutMs: 60 * 60_000,
    timer: {
      setInterval() {
        intervals += 1;
        return { dispose: () => undefined };
      },
      setTimeout(callback: () => void) {
        scan = callback;
        return { dispose: () => undefined };
      },
    },
  };
  await applyDispatch(ctx, resources);
  return {
    renews: () => renew.mock.calls.length,
    intervals: () => intervals,
    scan() {
      scan?.();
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

/** 把时钟往后拨 offsetMs 再跑一拍扫描，跑完拨回来。 */
function scanAt(harness: Harness, offsetMs: number): void {
  const base = Date.now();
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(base + offsetMs);
  try {
    harness.scan();
  } finally {
    nowSpy.mockRestore();
  }
}

describe('等批准/叫停/租约到期只报上级不改状态', () => {
  it('watch_alert 事件第一时间推通知给上级，不杀进程、不动状态', async () => {
    const harness = await makeHarness();
    await harness.emit(COMMAND_EVENT, {
      op: 'dispatch',
      taskId: 'watch-task',
      sessionId: 'm9-watch-task',
      memberId: 'marvis',
      title: '预警任务',
      text: '查说明书',
    });
    await harness.emit(BOARD_STATE_EVENT, {
      pluginId: 'task-board',
      state: {
        center: {
          tasks: [
            {
              id: 'watch-task',
              status: 'claimed',
              claim: { sessionId: 'm9-watch-task', memberId: 'marvis' },
            },
          ],
          events: [{ taskId: 'watch-task', kind: 'watch_alert', text: '预警', at: 2_000 }],
        },
        tasks: [],
      },
    });
    // 看得见的结果：推给上级的通知里写明会话和工作副本都原样留着，而不是强杀或放回重派。
    expect(
      harness
        .notices()
        .some(
          (item) =>
            item.kind === 'watch_alert' && item.message.includes('会话和工作副本都原样留着'),
        ),
    ).toBe(true);
  });
});

describe('派活不挂周期定时器，静默会话探测按需挂', () => {
  it('装载完一个周期定时器都不挂：空闲时零 setInterval', async () => {
    const harness = await makeHarness();
    expect(harness.intervals()).toBe(0);
    await harness.dispatch({
      taskId: 'no-interval',
      sessionId: 'm9-no-interval',
      memberId: 'marvis',
      title: '把说明书改好',
      text: '把说明书改好',
    });
    expect(harness.intervals()).toBe(0);
  });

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

    scanAt(harness, 11 * 60_000);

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
    // 回帧本身就是派活这一拍：ACP 状态一到就顺手对一次镜像，不等定时器。
    await harness.emit(ACP_STATE_EVENT, {
      sessionId: 'm9-framed',
      memberId: 'marvis',
      status: 'running',
    });
    // 回帧当场就续了一次：续租由事件推着走，不等定时器。
    expect(harness.renews()).toBe(1);
    await harness.emit(ACP_PAUSE_EVENT, { paused: true });

    scanAt(harness, 11 * 60_000);

    expect(harness.renews()).toBe(2);
    expect(harness.notices().filter((item) => item.kind === 'center_renew_skipped')).toHaveLength(
      0,
    );
  });
});

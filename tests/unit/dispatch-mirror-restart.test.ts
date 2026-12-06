import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ATTENTION_EVENT = 'member/attention';
const ACP_STATE_EVENT = 'acp/state';
const ACP_PAUSE_EVENT = 'acp/pause';
const BOARD_STATE_EVENT = 'task-board/state';
const NOTICE_EVENT = 'dispatch/notice';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

interface HarnessTask {
  readonly id: string;
  readonly status: string;
  readonly claim: Record<string, unknown> | null;
}

interface Harness {
  readonly events: HarnessEvent[];
  readonly center: ReturnType<typeof createCenterService>;
  dispatch(payload: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  tasks(): HarnessTask[];
  task(id: string): HarnessTask | undefined;
}

async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  const center = createCenterService({ now: () => 1_000 });
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      events.push({ event, payload });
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
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  };
  await applyDispatch(ctx, resources);
  return {
    events,
    center,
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
    tasks() {
      return center.view().tasks as unknown as HarnessTask[];
    },
    task(id) {
      return (center.view().tasks as unknown as HarnessTask[]).find((item) => item.id === id);
    },
  };
}

function publish(harness: Harness, id: string, scope: string): void {
  harness.center.publish(
    { role: 'scheduler' },
    {
      id,
      title: `任务 ${id}`,
      goal: `把 ${id} 改好`,
      readOnly: false,
      writeScope: [scope],
      steps: ['按任务卡做'],
      verify: '跑单测',
    },
  );
}

function taskNoticeCount(events: HarnessEvent[], needle: string): number {
  return events.filter((item) => {
    if (item.event !== NOTICE_EVENT || item.payload['kind'] !== 'task_center') return false;
    const message = item.payload['message'];
    return typeof message === 'string' && message.includes(needle);
  }).length;
}

describe('派活程序风重启后对账', () => {
  it('重启后对不上会话的在做任务放回队里，bySelf 和有会话的不动', async () => {
    const harness = await makeHarness();

    // 三件：孤儿（会话没了）、主助手自己标在做的、会话还在的。
    publish(harness, 'orphan', 'a');
    publish(harness, 'self', 'b');
    publish(harness, 'alive', 'c');
    harness.center.claim(
      { role: 'dispatcher' },
      {
        taskId: 'orphan',
        memberId: 'member-a',
        sessionId: 'gone-session',
      },
    );
    harness.center.claim(
      { role: 'dispatcher' },
      {
        taskId: 'alive',
        memberId: 'member-b',
        sessionId: 'live-session',
      },
    );
    harness.center.act(
      'startBySelf',
      { role: 'scheduler' },
      {
        taskId: 'self',
        who: '主助手',
        note: '自己标在做',
      },
    );

    // 现有会话：live-session 还在跑；gone-session 不在。
    await harness.emit(ACP_STATE_EVENT, {
      sessionId: 'live-session',
      memberId: 'member-b',
      status: 'running',
    });
    // 暂停派活，免得任务中心自己的派活程序也在这一拍对账，只验派活程序这一处。
    await harness.emit(ACP_PAUSE_EVENT, { paused: true });
    // 拿到任务中心状态：触发风重启后对账。
    await harness.emit(BOARD_STATE_EVENT, {
      pluginId: 'task-board',
      state: { center: harness.center.view(), tasks: [] },
    });

    // 孤儿被放回队里，原因是风重启。
    const orphan = harness.task('orphan');
    expect(orphan?.status).toBe('open');
    expect(orphan?.claim).toBeNull();
    const requeued = harness.center
      .view()
      .events.filter((item) => item.taskId === 'orphan' && item.kind === 'requeued');
    expect(requeued).toHaveLength(1);
    expect(requeued[0]?.text).toContain('风重启');

    // 主助手自己标在做的：不动。
    const self = harness.task('self');
    expect(self?.status).toBe('claimed');
    expect(self?.claim?.['bySelf']).toBe(true);

    // 会话还在的：不动。
    const alive = harness.task('alive');
    expect(alive?.status).toBe('claimed');
    expect(alive?.claim?.['sessionId']).toBe('live-session');
  });

  it('重复验收（已经验收通过）不再发任务中心提示', async () => {
    const harness = await makeHarness();
    await harness.dispatch({
      taskId: 'dup-1',
      sessionId: 'm9-dup-1',
      memberId: 'feng',
      title: '任务 dup-1',
      text: '把 dup-1 改好',
    });

    // 主助手先在任务中心把这件验收通过了，派活镜像还在。
    // 自做打勾的 note 要带提交号或文件位置（6e820dd 起的要求）。
    const accepted = harness.center.accept(
      { role: 'scheduler' },
      {
        taskId: 'dup-1',
        note: '主助手验收 提交 6b6c197',
      },
    );
    expect(accepted.ok).toBe(true);
    expect(harness.task('dup-1')?.status).toBe('accepted');

    const before = taskNoticeCount(harness.events, '验收');

    // 成员随后交回结果：再验收一次是「已经验收通过」，不该再弹提示。
    await harness.emit(ATTENTION_EVENT, {
      sessionId: 'm9-dup-1',
      reason: 'completed',
      title: '做完一轮',
      body: '改好了，跑过单测',
    });

    expect(taskNoticeCount(harness.events, '验收')).toBe(before);
    expect(harness.task('dup-1')?.status).toBe('accepted');
  });
});

import { describe, expect, it } from 'vitest';
import type { Actor } from '../../plugins/task-board/center.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ACP_COMMAND_EVENT = 'acp/command';
const ACP_STATE_EVENT = 'acp/state';
const NOTICE_EVENT = 'dispatch/notice';

const SCHEDULER_ACTOR: Actor = { role: 'scheduler' };
const DISPATCHER_ACTOR: Actor = { role: 'dispatcher' };

type Payload = Record<string, unknown>;
type Listener = (payload: Payload) => void | Promise<void>;

/** 派活插件的一套假外壳：任务中心真服务、acp/command 收进数组、其余事件照 ctx 分发。 */
async function makeHarness(options: { softTimeoutMs?: number; hardTimeoutMs?: number } = {}) {
  const listeners = new Map<string, Listener[]>();
  const center = createCenterService({ now: () => 1_000 });
  const acpCommands: Payload[] = [];
  const notices: Payload[] = [];
  const services: Payload[] = [];
  let acpResponder: ((payload: Payload) => void) | null = null;

  const ctx: Payload = {
    emit(event: string, payload: Payload): void {
      if (event === ACP_COMMAND_EVENT) {
        acpCommands.push(payload);
        acpResponder?.(payload);
      }
      if (event === NOTICE_EVENT) notices.push(payload);
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      const arr = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, arr);
      return () =>
        listeners.set(
          event,
          arr.filter((item) => item !== handler),
        );
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} as Payload }) },
    'task-board:center': center,
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
    // 软停、硬停各等这么久；单测里调小，免得等真时间。
    stopSoftTimeoutMs: options.softTimeoutMs ?? 50,
    stopHardTimeoutMs: options.hardTimeoutMs ?? 50,
    provide(kind: string, value: Payload) {
      if (kind === 'service') services.push(value);
      return () => undefined;
    },
  };
  await applyDispatch(ctx, resources);

  const emit = async (event: string, payload: Payload) => {
    for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const taskOf = (taskId: string) => center.view().tasks.find((item) => item.id === taskId);
  return {
    center,
    acpCommands,
    notices,
    emit,
    taskOf,
    eventsOf: (taskId: string) =>
      center
        .view()
        .events.filter((item) => item.taskId === taskId)
        .map((item) => ({ ...item })),
    /** 停会话发出去的那几条（派活本身起的 start/prompt 不算）。 */
    stopOps: () =>
      acpCommands
        .map((item) => String(item['op']))
        .filter((op) => op !== 'start' && op !== 'prompt'),
    /** 插件提供的 pod service（「停下」走它拿回执）。 */
    service: () => services[0] as Record<string, (...args: unknown[]) => Promise<Payload>>,
    /** 假成员：收到某条 acp/command 时怎么回。 */
    respondAcpCommand(fn: ((payload: Payload) => void) | null) {
      acpResponder = fn;
    },
    /** 派一件活，等派完。 */
    async dispatch(payload: Payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])])
        await handler({ op: 'dispatch', ...payload });
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    /** 照命令入口送一条 dispatch/command（插件这一侧不返回它自己的 Promise）。 */
    async command(payload: Payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) await handler(payload);
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

const TASK = { title: '把右栏收干净', text: '把右栏收干净' };

async function waitFor(check: () => boolean, ms = 2000) {
  const startedAt = Date.now();
  while (!check()) {
    if (Date.now() - startedAt > ms) throw new Error('等不到要的状态');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('右栏「停下」：按任务编号停掉会话再放回排队', () => {
  it('软停停掉会话，任务回到排队、不被作废', async () => {
    const h = await makeHarness();
    await h.dispatch({ taskId: 'stop-soft', sessionId: 's-soft', memberId: 'feng', ...TASK });
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 's-soft',
      memberId: 'feng',
      status: 'running',
    });
    expect(h.taskOf('stop-soft')?.status).toBe('claimed');
    // 成员收到 cancel 就停下并回关闭帧。
    h.respondAcpCommand((payload) => {
      if (payload['op'] !== 'cancel') return;
      void h.emit(ACP_STATE_EVENT, {
        sessionId: 's-soft',
        memberId: 'feng',
        status: 'closed',
      });
    });

    const result = await h.service()['stopTask']?.({ taskId: 'stop-soft' });

    expect(result).toMatchObject({
      ok: true,
      stopped: 'soft',
      requeued: true,
      sessionId: 's-soft',
    });
    // 先软停，软停落地就不硬停。
    expect(h.stopOps()).toEqual(['cancel']);
    // 停完是排队待领，不是作废，也不是失联。
    expect(h.taskOf('stop-soft')?.status).toBe('open');
    expect(h.taskOf('stop-soft')?.statusLabel).toBe('排队中');
    const kinds = h.eventsOf('stop-soft').map((item) => item.kind);
    expect(kinds).toContain('requeued');
    expect(kinds).not.toContain('cancelled');
    // 关会话那条回帧落在放回之前，也不该把这件按进程退出记失联。
    expect(kinds).not.toContain('process_exited');
    expect(String(h.notices.at(-1)?.['message'])).toContain('已停下');
    // 停下成功是正常结果，用普通色通知（task_stopped 不在提醒名单里）。
    expect(h.notices.at(-1)?.['kind']).toBe('task_stopped');
  });

  it('软停不落地就转硬停：kill-parent 之后才算停下', async () => {
    const h = await makeHarness({ softTimeoutMs: 20 });
    await h.dispatch({ taskId: 'stop-hard', sessionId: 's-hard', memberId: 'feng', ...TASK });
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 's-hard',
      memberId: 'feng',
      status: 'running',
    });
    // cancel 不理会：软停等不到关闭帧，才轮到硬停。
    h.respondAcpCommand((payload) => {
      if (payload['op'] !== 'kill-parent') return;
      void h.emit(ACP_STATE_EVENT, {
        sessionId: 's-hard',
        memberId: 'feng',
        status: 'closed',
      });
    });

    const result = await h.service()['stopTask']?.({ taskId: 'stop-hard' });

    expect(result).toMatchObject({ ok: true, stopped: 'hard', requeued: true });
    expect(h.stopOps()).toEqual(['cancel', 'kill-parent']);
    expect(h.taskOf('stop-hard')?.status).toBe('open');
  });

  it('硬停后也没等到会话关掉：说明写成大白话，不出现回帧、硬停', async () => {
    const h = await makeHarness({ softTimeoutMs: 20, hardTimeoutMs: 20 });
    await h.dispatch({ taskId: 'stop-wait', sessionId: 's-wait', memberId: 'feng', ...TASK });
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 's-wait',
      memberId: 'feng',
      status: 'running',
    });
    // 谁都不理会：软停、硬停都等不到会话关掉。
    h.respondAcpCommand(null);

    const result = await h.service()['stopTask']?.({ taskId: 'stop-wait' });

    expect(result).toMatchObject({ ok: true, stopped: 'hard-wait', requeued: true });
    expect(h.stopOps()).toEqual(['cancel', 'kill-parent']);
    // 照实说会话还没停下，任务先放回排队，不用行话。
    const message = String(h.notices.at(-1)?.['message']);
    expect(message).toContain('「把右栏收干净」的会话叫停后还没停下来，任务先放回排队');
    expect(message).toContain('做了一半的改动留在原处');
    expect(message).not.toContain('回帧');
    expect(message).not.toContain('硬停');
    expect(h.notices.at(-1)?.['kind']).toBe('task_stopped');
    expect(h.taskOf('stop-wait')?.status).toBe('open');
  });

  it('Marvis 的会话走它自己的停法：软停 cancel，硬停 close，不发 kill-parent', async () => {
    const h = await makeHarness({ softTimeoutMs: 20 });
    await h.dispatch({
      taskId: 'stop-marvis',
      sessionId: 's-marvis',
      memberId: 'marvis',
      title: '把资料导出来',
      text: '把资料导出来',
    });
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 's-marvis',
      memberId: 'marvis',
      status: 'running',
    });
    h.respondAcpCommand((payload) => {
      if (payload['op'] !== 'close') return;
      void h.emit(ACP_STATE_EVENT, {
        sessionId: 's-marvis',
        memberId: 'marvis',
        status: 'closed',
      });
    });

    const result = await h.service()['stopTask']?.({ taskId: 'stop-marvis' });

    expect(result).toMatchObject({ ok: true, stopped: 'hard', requeued: true });
    expect(h.stopOps()).toEqual(['cancel', 'close']);
    expect(h.acpCommands.every((item) => item['memberId'] === 'marvis')).toBe(true);
    expect(h.taskOf('stop-marvis')?.status).toBe('open');
  });

  it('找不到会话时只把任务放回排队，并回一句说明', async () => {
    const h = await makeHarness();
    h.center.publish(SCHEDULER_ACTOR, {
      id: 'stop-none',
      title: '整理右栏',
      goal: '整理右栏',
      steps: ['整理'],
      verify: '看一遍',
      taskType: '派活',
      readOnly: true,
    });
    h.center.claim(DISPATCHER_ACTOR, { taskId: 'stop-none', memberId: 'feng' });
    expect(h.taskOf('stop-none')?.status).toBe('claimed');

    const result = await h.service()['stopTask']?.({ taskId: 'stop-none' });

    expect(result).toMatchObject({ ok: true, stopped: 'none', requeued: true, sessionId: '' });
    expect(h.acpCommands).toHaveLength(0);
    expect(h.taskOf('stop-none')?.status).toBe('open');
    const message = String(h.notices.at(-1)?.['message']);
    expect(message).toContain('没找到');
    expect(message).toContain('放回排队');
  });

  it('放回排队没成时通知仍用提醒色 task_center', async () => {
    const h = await makeHarness();
    await h.dispatch({ taskId: 'stop-fail', sessionId: 's-fail', memberId: 'feng', ...TASK });
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 's-fail',
      memberId: 'feng',
      status: 'running',
    });
    h.respondAcpCommand((payload) => {
      if (payload['op'] !== 'cancel') return;
      void h.emit(ACP_STATE_EVENT, {
        sessionId: 's-fail',
        memberId: 'feng',
        status: 'closed',
      });
    });
    // 任务中心放回失败：这条通知仍归提醒色。
    (h.center as unknown as Payload)['requeue'] = () => ({ ok: false, error: '放回没成' });

    const result = await h.service()['stopTask']?.({ taskId: 'stop-fail' });

    expect(result).toMatchObject({ ok: false, requeued: false });
    const notice = h.notices.find((item) => String(item['message']).includes('放回排队没成'));
    expect(notice?.['kind']).toBe('task_center');
  });

  it('命令入口发 stopTask 走同一条路：任务回到排队', async () => {
    const h = await makeHarness();
    await h.dispatch({ taskId: 'stop-cmd', sessionId: 's-cmd', memberId: 'feng', ...TASK });
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 's-cmd',
      memberId: 'feng',
      status: 'running',
    });
    h.respondAcpCommand((payload) => {
      if (payload['op'] !== 'cancel') return;
      void h.emit(ACP_STATE_EVENT, {
        sessionId: 's-cmd',
        memberId: 'feng',
        status: 'closed',
      });
    });

    await h.command({ op: 'stopTask', taskId: 'stop-cmd' });

    await waitFor(() => h.taskOf('stop-cmd')?.status === 'open');
    expect(h.stopOps()).toEqual(['cancel']);
    expect(h.eventsOf('stop-cmd').map((item) => item.kind)).toContain('requeued');
  });
});

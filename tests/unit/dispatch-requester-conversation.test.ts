import { describe, expect, it } from 'vitest';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

type Rpc = Record<string, unknown>;

function isRecord(value: unknown): value is Rpc {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

describe('派活带上派活方会话', () => {
  it('带 conversationId 起的 MCP 调 dispatch_task：命令里有 requesterConversationId，派活插件记在派活记录里', async () => {
    // 1) MCP 侧：用 conversationId 起服务，调 dispatch_task，看发出的命令。
    const sent: Rpc[] = [];
    let clock = 0;
    const server = createMcpServer({
      // 假时钟：派活确认那 20 秒里睡一下就把钟拨过去，不真等。
      now: () => clock,
      sleep: (ms: number) => {
        clock += ms;
        return Promise.resolve();
      },
      sendCommand: (command: Rpc) => {
        sent.push(command);
        return Promise.resolve({
          plugins: [],
          states: {
            'dispatch/state': {
              state: {
                dispatchRecords: [],
                dispatchFailures: [],
                deferredTaskIds: [],
              },
            },
          },
        });
      },
      conversationId: 'conv-dispatcher-1',
    });
    await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
    await server.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'dispatch_task',
        arguments: {
          title: '改甲',
          text: '把甲改一下',
          taskId: 't-requester',
          memberId: 'feng',
        },
      },
    });
    // 回执里一直没这件的记录：派活确认那几拍只问状态，派活命令只发了一条。
    const dispatches = sent.filter(
      (command) => isRecord(command['payload']) && command['payload']['op'] === 'dispatch',
    );
    expect(dispatches.length).toBe(1);
    expect(sent[0]).toBe(dispatches[0]);
    expect(sent[0]).toMatchObject({
      pluginId: 'dispatch',
      event: 'dispatch/command',
      payload: {
        op: 'dispatch',
        taskId: 't-requester',
        requesterConversationId: 'conv-dispatcher-1',
      },
    });

    // 2) 派活插件侧：把这条命令喂给派活插件，看派活记录里原样存下来了。
    const listeners = new Map<string, ((payload: Rpc) => void | Promise<void>)[]>();
    const events: { event: string; payload: Rpc }[] = [];
    const ctx: Rpc = {
      emit(event: string, payload: Rpc): void {
        events.push({ event, payload });
        for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
      },
      on(event: string, handler: (payload: Rpc) => void | Promise<void>): () => void {
        const current = [...(listeners.get(event) ?? []), handler];
        listeners.set(event, current);
        return () => {
          listeners.set(
            event,
            current.filter((item) => item !== handler),
          );
        };
      },
      effect(run: () => (() => void) | void): () => void {
        run();
        return () => undefined;
      },
      'settings:service': { all: () => ({ values: {} }) },
      'dispatch-rules:service': {
        plan: () => ({
          memberId: 'feng',
          model: '',
          effort: '',
          allowSameVendorSubSessions: false,
          queued: false,
          ruleId: 'test-rule',
          reasons: [],
        }),
      },
    };
    const resources = {
      dataDir: '/data/dispatch',
      pluginDir: '/plugins/dispatch',
      timer: { setInterval: () => ({ dispose: () => undefined }) },
    };
    await applyDispatch(ctx, resources);
    const commandPayload = isRecord(sent[0]!['payload']) ? sent[0]!['payload'] : {};
    for (const handler of [...(listeners.get('dispatch/command') ?? [])]) {
      await handler(commandPayload);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const states = events.filter((item) => item.event === 'dispatch/state');
    const last = states.at(-1);
    const state = isRecord(last?.payload['state']) ? last.payload['state'] : {};
    const records = Array.isArray(state['dispatchRecords'])
      ? (state['dispatchRecords'] as Rpc[])
      : [];
    expect(records.length).toBeGreaterThan(0);
    expect(records[0]!['requesterConversationId']).toBe('conv-dispatcher-1');
  });
});

/** 定时任务经 dispatchScheduled 派活：验证目标会话透传与成员交回回送。 */
async function makeScheduledHarness() {
  const listeners = new Map<string, ((payload: Rpc) => void | Promise<void>)[]>();
  const emitted: { event: string; payload: Rpc }[] = [];
  const center = createCenterService({ now: () => 1_000 });
  let service: Rpc = {};
  const ctx: Rpc = {
    emit(event: string, payload: Rpc): void {
      emitted.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: (payload: Rpc) => void | Promise<void>): () => void {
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
    'settings:service': { all: () => ({ values: {} }) },
    'dispatch-rules:service': {
      get: () => ({ members: [] }),
      plan: () => ({
        memberId: 'feng',
        model: '',
        effort: '',
        allowSameVendorSubSessions: false,
        queued: false,
        ruleId: 'test-rule',
        reasons: [],
      }),
    },
    'task-board:center': center,
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
    provide: (name: string, provided: Rpc) => {
      if (name === 'service') service = provided;
      return () => undefined;
    },
  };
  await applyDispatch(ctx, resources);
  return {
    center,
    service,
    emitted,
    messages() {
      return emitted.filter(
        (item) => item.event === 'groups/command' && item.payload['op'] === 'message',
      );
    },
    async emit(event: string, payload: Rpc) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
  };
}

function completed(sessionId: string) {
  return {
    type: 'member/attention',
    pluginId: 'member-feng',
    memberId: 'feng',
    sessionId,
    round: 1,
    reason: 'completed',
    title: 'Feng 已完成',
    body: '改好了，跑过单测',
    taskComplete: true,
  };
}

describe('定时派活带目标会话：交回发回那个会话，没带的照旧', () => {
  it('带 resultSessionId 的定时派活，成员交回后发到目标会话，任务中心留痕', async () => {
    const h = await makeScheduledHarness();
    const result = await (h.service['dispatchScheduled'] as (p: Rpc) => Promise<unknown>)({
      taskId: 'sched-target-1',
      sessionId: 'm-sched-target-1',
      memberId: 'feng',
      title: '定时检查',
      text: '检查队列',
      resultSessionId: 'conv-target-77',
    });
    expect(result).toMatchObject({ ok: true });

    await h.emit('member/attention', completed('m-sched-target-1'));

    const messages = h.messages();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.payload).toMatchObject({
      op: 'message',
      sessionId: 'conv-target-77',
      memberId: 'app',
    });
    // 任务中心同时留痕：那件活发布进中心并被验收。
    const task = (h.center.view().tasks as unknown as Rpc[]).find(
      (item) => item['id'] === 'sched-target-1',
    );
    expect(task).toBeDefined();
    expect(['accepted', 'submitted', 'doing']).toContain(task?.['status']);
  });

  it('没带 resultSessionId 的定时派活照旧派，成员交回不发到任何会话', async () => {
    const h = await makeScheduledHarness();
    const result = await (h.service['dispatchScheduled'] as (p: Rpc) => Promise<unknown>)({
      taskId: 'sched-plain-1',
      sessionId: 'm-sched-plain-1',
      memberId: 'feng',
      title: '定时检查',
      text: '检查队列',
    });
    expect(result).toMatchObject({ ok: true });

    await h.emit('member/attention', completed('m-sched-plain-1'));

    expect(h.messages()).toHaveLength(0);
  });
});

import { describe, expect, it } from 'vitest';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const planUrl = new URL('../../plugins/dispatch-rules/plan.mjs', import.meta.url).href;

const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};
const { planDispatch } = (await import(planUrl)) as {
  planDispatch: (
    rules: Record<string, unknown>,
    request: Record<string, unknown>,
    running: Record<string, number>,
  ) => Record<string, unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ACP_COMMAND_EVENT = 'acp/command';
const ACP_STATE_EVENT = 'acp/state';
const DISPATCH_STATE_EVENT = 'dispatch/state';
const NOTICE_EVENT = 'dispatch/notice';
const TASK_BOARD_COMMAND_EVENT = 'task-board/command';
const RULES_SERVICE = 'dispatch-rules:service';

/** 规则夹具：系统环境的活只给 Marvis（Marvis 2 件、风 6 件），其余按默认先后。 */
const RULES: Record<string, unknown> = {
  version: 1,
  taskTags: [{ id: 'sys-env', name: '系统环境', keywords: ['注册表', '系统环境'] }],
  members: [
    { memberId: 'marvis', enabled: true, tags: ['sys-env'], maxConcurrent: 2 },
    { memberId: 'feng', enabled: true, tags: [], maxConcurrent: 6 },
  ],
  assignmentRules: [
    { id: 'sys-env-only-marvis', when: { tags: ['sys-env'] }, prefer: ['marvis'], exclusive: true },
  ],
  modelRoutes: [],
  defaultMemberOrder: ['marvis', 'feng'],
};

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

interface PlanCall {
  readonly request: Record<string, unknown>;
  readonly running: Record<string, number>;
}

interface Harness {
  readonly events: HarnessEvent[];
  dispatch(payload: Record<string, unknown>): Promise<void>;
  startMember(memberId: string, sessionId: string): Promise<void>;
  latestState(): Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 假规则服务：记下调用参数，再照真实规则算法给出方案。 */
function makeRulesService(rules: Record<string, unknown> = RULES): {
  service: Record<string, unknown>;
  calls: PlanCall[];
} {
  const calls: PlanCall[] = [];
  const service: Record<string, unknown> = {
    plan(
      request: Record<string, unknown>,
      running: Record<string, number>,
    ): Record<string, unknown> {
      calls.push({ request, running });
      return planDispatch(rules, request, running);
    },
  };
  return { service, calls };
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function makeHarness(
  service?: Record<string, unknown>,
  options: { viaReflect?: boolean } = {},
): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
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
  };
  if (service !== undefined && options.viaReflect !== true) {
    ctx[RULES_SERVICE] = service;
  }
  if (service !== undefined && options.viaReflect === true) {
    ctx['reflect'] = {
      get(name: unknown) {
        return name === RULES_SERVICE ? service : undefined;
      },
    };
  }
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  };
  await applyDispatch(ctx, resources);
  return {
    events,
    async dispatch(payload: Record<string, unknown>): Promise<void> {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await settle();
    },
    async startMember(memberId: string, sessionId: string): Promise<void> {
      for (const handler of [...(listeners.get(ACP_STATE_EVENT) ?? [])]) {
        await handler({ sessionId, memberId, status: 'running' });
      }
      await settle();
    },
    latestState(): Record<string, unknown> {
      const states = events.filter((item) => item.event === DISPATCH_STATE_EVENT);
      const last = states[states.length - 1];
      return last === undefined ? {} : isRecord(last.payload['state']) ? last.payload['state'] : {};
    },
  };
}

function acpStartPayloads(harness: Harness): Record<string, unknown>[] {
  return harness.events
    .filter(
      (item) =>
        item.event === ACP_COMMAND_EVENT &&
        isRecord(item.payload) &&
        item.payload['op'] === 'start',
    )
    .map((item) => item.payload);
}

function notices(harness: Harness): string[] {
  return harness.events
    .filter((item) => item.event === NOTICE_EVENT)
    .map((item) => textOf(item.payload['message']));
}

describe('dispatch/server 照派活规则挑成员和模型', () => {
  it('卡里写改注册表、没点名时派给 Marvis，并把理由写进派活记录', async () => {
    const { service, calls } = makeRulesService();
    const harness = await makeHarness(service);
    await harness.dispatch({
      taskId: 'task-sys',
      sessionId: 'session-sys',
      title: '系统环境任务',
      text: '把系统环境里的注册表项改一下',
    });
    const starts = acpStartPayloads(harness);
    expect(starts.length).toBe(1);
    expect(starts[0]?.['memberId']).toBe('marvis');
    expect(calls[0]?.request['text']).toBe('把系统环境里的注册表项改一下');
    expect(calls[0]?.running).toEqual({});
    const records: unknown = harness.latestState()['dispatchRecords'];
    expect(Array.isArray(records)).toBe(true);
    const recordList: unknown[] = Array.isArray(records) ? records : [];
    const record: unknown = recordList.length > 0 ? recordList[0] : undefined;
    expect(isRecord(record) ? record['memberId'] : '').toBe('marvis');
    expect(isRecord(record) ? textOf(record['reason']).includes('标签') : false).toBe(true);
  });

  it('没点名时按默认先后派给 Marvis', async () => {
    const { service } = makeRulesService();
    const harness = await makeHarness(service);
    await harness.dispatch({
      taskId: 'task-plain',
      sessionId: 'session-plain',
      title: '整理会议记录',
      text: '整理今天的会议记录',
    });
    const starts = acpStartPayloads(harness);
    expect(starts.length).toBe(1);
    expect(starts[0]?.['memberId']).toBe('marvis');
  });

  it('规则允许同厂商子会话时启动载荷带 true', async () => {
    const { service } = makeRulesService({
      ...RULES,
      members: [
        { memberId: 'claude', tier: 'main', enabled: true, allowSameVendorSubSessions: true },
      ],
      defaultMemberOrder: ['claude'],
    });
    const harness = await makeHarness(service);
    await harness.dispatch({
      taskId: 'task-allow-sub-sessions',
      sessionId: 'session-allow-sub-sessions',
      title: '开子会话',
      text: '整理今天的会议记录',
    });

    expect(acpStartPayloads(harness)[0]).toMatchObject({
      memberId: 'claude',
      allowSubSessions: true,
    });
  });

  it('规则没开同厂商子会话时启动载荷带 false', async () => {
    const { service } = makeRulesService({
      ...RULES,
      members: [{ memberId: 'claude', tier: 'main', enabled: true }],
      defaultMemberOrder: ['claude'],
    });
    const harness = await makeHarness(service);
    await harness.dispatch({
      taskId: 'task-deny-sub-sessions',
      sessionId: 'session-deny-sub-sessions',
      title: '禁子会话',
      text: '整理今天的会议记录',
    });

    expect(acpStartPayloads(harness)[0]).toMatchObject({
      memberId: 'claude',
      allowSubSessions: false,
    });
  });

  it('直接点名派活即使规则返回 true 也按关闭处理', async () => {
    const { service } = makeRulesService({
      ...RULES,
      members: [
        { memberId: 'claude', tier: 'main', enabled: true, allowSameVendorSubSessions: true },
      ],
      defaultMemberOrder: ['claude'],
    });
    const harness = await makeHarness(service);
    await harness.dispatch({
      taskId: 'task-direct-sub-sessions',
      sessionId: 'session-direct-sub-sessions',
      memberId: 'claude',
      title: '点名派活',
      text: '整理今天的会议记录',
    });

    expect(acpStartPayloads(harness)[0]).toMatchObject({
      memberId: 'claude',
      allowSubSessions: false,
    });
  });

  it('规则结果不是布尔 true 时启动载荷仍带 false', async () => {
    const service: Record<string, unknown> = {
      plan: () => ({
        memberId: 'claude',
        model: '',
        effort: '',
        allowSameVendorSubSessions: 'true',
        queued: false,
        ruleId: 'non-boolean',
        reasons: [],
      }),
    };
    const harness = await makeHarness(service);
    await harness.dispatch({
      taskId: 'task-non-boolean-sub-sessions',
      sessionId: 'session-non-boolean-sub-sessions',
      title: '非布尔值',
      text: '整理今天的会议记录',
    });

    expect(acpStartPayloads(harness)[0]).toMatchObject({
      memberId: 'claude',
      allowSubSessions: false,
    });
  });

  it('Marvis 两件都满时进排队列表，不派出去', async () => {
    const { service, calls } = makeRulesService();
    const harness = await makeHarness(service);
    await harness.startMember('marvis', 'run-1');
    await harness.startMember('marvis', 'run-2');
    await harness.dispatch({
      taskId: 'task-queue',
      sessionId: 'session-queue',
      title: '系统环境任务',
      text: '改一下注册表',
    });
    expect(acpStartPayloads(harness).length).toBe(0);
    const deferred = harness.latestState()['deferredTaskIds'];
    expect(Array.isArray(deferred) ? deferred : []).toContain('task-queue');
    expect(notices(harness).some((message) => message.includes('排队'))).toBe(true);
    expect(calls[0]?.running).toEqual({ marvis: 2 });
  });

  it('点名风时派给风', async () => {
    const { service } = makeRulesService();
    const harness = await makeHarness(service);
    await harness.dispatch({
      taskId: 'task-feng',
      sessionId: 'session-feng',
      memberId: 'feng',
      title: '改派活插件',
      text: '把派活插件改一下',
    });
    const starts = acpStartPayloads(harness);
    expect(starts.length).toBe(1);
    expect(starts[0]?.['memberId']).toBe('feng');
  });

  it('拿不到规则服务时照旧派活，并给出中文提示', async () => {
    const harness = await makeHarness();
    await harness.dispatch({
      taskId: 'task-legacy',
      sessionId: 'session-legacy',
      memberId: 'fake-member',
      title: '旧行为',
      text: '整理今天的会议记录',
    });
    const starts = acpStartPayloads(harness);
    expect(starts.length).toBe(1);
    expect(starts[0]?.['memberId']).toBe('fake-member');
    expect(notices(harness).some((message) => message.includes('派活规则服务不可用'))).toBe(true);
  });

  it('规则服务只经运行时 reflect 提供时也能拿到', async () => {
    const { service } = makeRulesService();
    const harness = await makeHarness(service, { viaReflect: true });
    await harness.dispatch({
      taskId: 'task-reflect',
      sessionId: 'session-reflect',
      title: '运行时取服务',
      text: '整理今天的会议记录',
    });
    const starts = acpStartPayloads(harness);
    expect(starts.length).toBe(1);
    expect(starts[0]?.['memberId']).toBe('marvis');
    expect(notices(harness).some((message) => message.includes('派活规则服务不可用'))).toBe(false);
  });

  it('规则方案为空时派活记成失败，任务清单上也能看到', async () => {
    const service: Record<string, unknown> = {
      plan: () => ({ memberId: '', queued: false, ruleId: '', reasons: ['没有可选成员'] }),
    };
    const harness = await makeHarness(service);
    await harness.dispatch({
      taskId: 'task-empty-plan',
      sessionId: 'session-empty-plan',
      title: '空方案',
      text: '整理今天的会议记录',
    });

    expect(acpStartPayloads(harness).length).toBe(0);
    expect(notices(harness).some((message) => message.includes('派活规则没有定下成员'))).toBe(true);
    const failures: readonly unknown[] = Array.isArray(harness.latestState()['dispatchFailures'])
      ? (harness.latestState()['dispatchFailures'] as readonly unknown[])
      : [];
    const failure = failures[0];
    expect(isRecord(failure) ? failure['status'] : '').toBe('failed');
    expect(isRecord(failure) ? textOf(failure['reason']) : '').toContain('没有可选成员');

    const boardQueues = harness.events.filter(
      (item) =>
        item.event === TASK_BOARD_COMMAND_EVENT &&
        isRecord(item.payload) &&
        item.payload['op'] === 'queue',
    );
    const boardPayload = boardQueues.at(-1)?.payload;
    expect(isRecord(boardPayload) ? textOf(boardPayload['status']) : '').toBe('failed');
    expect(isRecord(boardPayload) ? textOf(boardPayload['failureReason']) : '').toContain(
      '没有可选成员',
    );
  });
});

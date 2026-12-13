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
const SHUTDOWN_PREPARE_EVENT = 'shutdown/prepare';
const SHUTDOWN_RUNNING_EVENT = 'shutdown/running';
const RULES_SERVICE = 'dispatch-rules:service';

const RULES: Record<string, unknown> = {
  version: 1,
  taskTags: [],
  members: [{ memberId: 'feng', enabled: true, tags: [], maxConcurrent: 3 }],
  assignmentRules: [],
  modelRoutes: [],
  defaultMemberOrder: ['feng'],
};

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

interface Harness {
  readonly events: { event: string; payload: Record<string, unknown> }[];
  dispatch(payload: Record<string, unknown>): Promise<void>;
  prepare(requestId: string): Promise<void>;
  startSession(sessionId: string): Promise<void>;
  close(): void;
}

async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const cleanups: (() => void)[] = [];
  const rulesService = {
    plan(request: Record<string, unknown>, running: Record<string, number>) {
      return planDispatch(RULES, request, running);
    },
  };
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
      return () =>
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
    },
    effect(run: () => (() => void) | void) {
      const stop = run();
      if (typeof stop === 'function') cleanups.push(stop);
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    [RULES_SERVICE]: rulesService,
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: () => ({ dispose: () => undefined }),
    },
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
    async prepare(requestId: string): Promise<void> {
      const payload = { requestId };
      for (const handler of [...(listeners.get(SHUTDOWN_PREPARE_EVENT) ?? [])]) {
        await handler(payload);
      }
      await settle();
    },
    async startSession(sessionId: string): Promise<void> {
      for (const handler of [...(listeners.get(ACP_STATE_EVENT) ?? [])]) {
        await handler({ sessionId, memberId: 'feng', status: 'running' });
      }
      await settle();
    },
    close(): void {
      for (const stop of cleanups) stop();
    },
  };
}

function startCommands(events: readonly { event: string; payload: Record<string, unknown> }[]) {
  return events.filter(
    (item) =>
      item.event === ACP_COMMAND_EVENT && isRecord(item.payload) && item.payload['op'] === 'start',
  );
}

function runningReports(events: readonly { event: string; payload: Record<string, unknown> }[]) {
  return events.filter((item) => item.event === SHUTDOWN_RUNNING_EVENT);
}

describe('派活插件收到准备关停就收手', () => {
  it('回在跑会话数，之后不再领新活也不起新会话', async () => {
    const harness = await makeHarness();
    try {
      await harness.startSession('session-running');
      await harness.prepare('req-1');
      const reports = runningReports(harness.events);
      expect(reports.length).toBeGreaterThan(0);
      expect(reports[reports.length - 1]?.payload['count']).toBe(1);
      expect(reports[reports.length - 1]?.payload['requestId']).toBe('req-1');

      await harness.dispatch({
        taskId: 'task-after-prepare',
        sessionId: 'session-after-prepare',
        title: '关停后别再派',
        text: '改文件',
        memberId: 'feng',
      });
      expect(startCommands(harness.events)).toEqual([]);
    } finally {
      harness.close();
    }
  });
});

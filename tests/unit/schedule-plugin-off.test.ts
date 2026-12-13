import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ACP_COMMAND_EVENT = 'acp/command';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 只装派活插件，不装定时任务插件：等于用户在插件开关里把「定时任务」关掉。
 * 派活插件照常收命令、起会话，派活服务也照常给（定时任务插件没在跑时没人调它）。
 */
async function makeHarness(): Promise<{ events: HarnessEvent[]; dispatchTask(): Promise<void> }> {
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
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  };
  await applyDispatch(ctx, resources);
  return {
    events,
    async dispatchTask() {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({
          op: 'dispatch',
          taskId: 'task-no-schedule',
          sessionId: 'session-no-schedule',
          memberId: 'fake-member',
          title: '没装定时任务插件也能派活',
          text: '做一件小事',
        });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
  };
}

function acpStarts(events: readonly HarnessEvent[]): Record<string, unknown>[] {
  return events
    .filter(
      (item) =>
        item.event === ACP_COMMAND_EVENT &&
        isRecord(item.payload) &&
        item.payload['op'] === 'start',
    )
    .map((item) => item.payload);
}

describe('关掉定时任务插件之后的派活', () => {
  it('定时任务插件不在，派活照常起会话', async () => {
    const harness = await makeHarness();

    await harness.dispatchTask();

    expect(acpStarts(harness.events)).toHaveLength(1);
  });

  it('派活插件不再依赖调度存档，也不再自己读调度表', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const manifest = JSON.parse(
      readFileSync(new URL('../../plugins/dispatch/package.json', import.meta.url), 'utf8'),
    ) as { fengApp: { requires: readonly string[] } };
    expect(manifest.fengApp.requires).not.toContain('dispatch:schedules-store');
    const source = readFileSync(
      new URL('../../plugins/dispatch/server/index.mjs', import.meta.url),
      'utf8',
    );
    expect(source).not.toContain('schedules.mjs');
    expect(source).not.toContain('createScheduleTable');
    expect(root.length).toBeGreaterThan(0);
  });
});

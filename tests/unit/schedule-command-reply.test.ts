import { describe, expect, it } from 'vitest';
import {
  parsePluginCommand,
  SCHEDULE_COMMAND_EVENT,
  type PluginClientEntry,
  type PluginManifest,
} from '../../packages/contracts/src/index';
import { executePluginCommand, type CommandHandlerDeps } from '../../apps/base/src/command-handler';

const SCHEDULE_ENTRIES: readonly PluginClientEntry[] = [
  { pluginId: 'schedule', title: '定时任务', url: '/plugins/schedule/client/index.js' },
];
const SCHEDULE_MANIFESTS: readonly PluginManifest[] = [
  {
    id: 'schedule',
    title: '定时任务',
    server: 'server/index.js',
    client: 'client/index.js',
    provides: [],
    requires: [],
    slots: [],
    permissions: [],
  },
];

function scheduleCommand(requestId: string) {
  return {
    type: 'plugin:event' as const,
    pluginId: 'schedule',
    requestId,
    event: SCHEDULE_COMMAND_EVENT,
    payload: { op: 'schedule-list' },
  };
}

function harness() {
  const emitted: { event: string; payload: Record<string, unknown> }[] = [];
  const replies: { requestId: string }[] = [];
  const value: CommandHandlerDeps = {
    manifests: () => SCHEDULE_MANIFESTS,
    emit: (event, payload) => {
      emitted.push({ event, payload });
    },
    load: () => Promise.resolve(),
    unload: () => Promise.resolve(),
    entries: () => SCHEDULE_ENTRIES,
    loadedPluginIds: () => new Set(['schedule']),
    reply: (_plugins, requestId) => {
      replies.push({ requestId });
    },
  };
  return { value, emitted, replies };
}

describe('定时插件 plugin:event 命令回执', () => {
  it('schedule/command 能过契约白名单，不再被基座静默丢掉', () => {
    const raw = scheduleCommand('req-sched-1');
    expect(parsePluginCommand(raw)).toEqual(raw);
  });

  it('收到定时插件命令后按 requestId 回执一次，并把事件送到插件', async () => {
    const h = harness();
    const raw = scheduleCommand('req-sched-2');
    const command = parsePluginCommand(raw);
    expect(command).not.toBeNull();
    await executePluginCommand(command!, h.value);
    expect(h.emitted).toEqual([
      { event: SCHEDULE_COMMAND_EVENT, payload: { op: 'schedule-list' } },
    ]);
    expect(h.replies).toHaveLength(1);
    expect(h.replies[0]?.requestId).toBe('req-sched-2');
  });

  it('schedule 插件处理命令后只回一条带 requestId 的状态事件', async () => {
    const listeners = new Map<string, ((payload: Record<string, unknown>) => void)[]>();
    const events: { event: string; payload: Record<string, unknown> }[] = [];
    const ctx = {
      emit(event: string, payload: Record<string, unknown>) {
        events.push({ event, payload });
      },
      on(event: string, handler: (payload: Record<string, unknown>) => void) {
        const next = [...(listeners.get(event) ?? []), handler];
        listeners.set(event, next);
        return () =>
          listeners.set(
            event,
            next.filter((item) => item !== handler),
          );
      },
      effect(run: () => (() => void) | void) {
        run();
        return () => undefined;
      },
      'dispatch:schedules-store': {
        list: () => [],
        put: () => undefined,
        upsert: () => undefined,
        remove: () => undefined,
      },
      'dispatch:service': {
        paused: () => false,
        dispatchScheduled: () => Promise.resolve({ ok: true }),
      },
    };
    const url = new URL('../../plugins/schedule/server/index.mjs', import.meta.url).href;
    const { default: applySchedule } = (await import(url)) as {
      default: (ctx: unknown, resources: unknown) => Promise<unknown>;
    };
    await applySchedule(ctx, {
      dataDir: '/data/schedule',
      pluginDir: '/plugins/schedule',
      timer: {
        setInterval: () => ({ dispose: () => undefined }),
        setTimeout: () => ({ dispose: () => undefined }),
      },
    });

    const before = events.length;
    for (const handler of listeners.get(SCHEDULE_COMMAND_EVENT) ?? []) {
      handler({ op: 'schedule-list', requestId: 'req-sched-3' });
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const states = events.slice(before).filter((event) => event.event === 'schedule/state');
    expect(states).toHaveLength(1);
    expect(states[0]?.payload['requestId']).toBe('req-sched-3');
  });
});

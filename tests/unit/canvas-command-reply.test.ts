import { describe, expect, it } from 'vitest';
import {
  CANVAS_COMMAND_EVENT,
  CANVAS_STATE_EVENT,
  parsePluginCommand,
  type PluginClientEntry,
  type PluginManifest,
} from '../../packages/contracts/src/index';
import { executePluginCommand, type CommandHandlerDeps } from '../../apps/base/src/command-handler';

const CANVAS_ENTRIES: readonly PluginClientEntry[] = [
  { pluginId: 'canvas', title: '画布', url: '/plugins/canvas/client/index.js' },
];
const CANVAS_MANIFESTS: readonly PluginManifest[] = [
  {
    id: 'canvas',
    title: '画布',
    server: 'server/index.js',
    client: 'client/index.js',
    provides: [],
    requires: [],
    slots: [],
    permissions: [],
  },
];

function canvasCommand(requestId: string, op = 'canvas.list') {
  return {
    type: 'plugin:event' as const,
    pluginId: 'canvas',
    requestId,
    event: CANVAS_COMMAND_EVENT,
    payload: { op, requestId },
  };
}

function harness() {
  const emitted: { event: string; payload: Record<string, unknown> }[] = [];
  const replies: { requestId: string }[] = [];
  const value: CommandHandlerDeps = {
    manifests: () => CANVAS_MANIFESTS,
    emit: (event, payload) => {
      emitted.push({ event, payload });
    },
    load: () => Promise.resolve(),
    unload: () => Promise.resolve(),
    entries: () => CANVAS_ENTRIES,
    loadedPluginIds: () => new Set(['canvas']),
    reply: (_plugins, requestId) => {
      replies.push({ requestId });
    },
  };
  return { value, emitted, replies };
}

describe('画布插件 plugin:event 命令回执', () => {
  it('canvas/command 能过契约白名单，不再被基座静默丢掉', () => {
    const raw = canvasCommand('req-canvas-1');
    expect(parsePluginCommand(raw)).toEqual(raw);
  });

  it('收到画布命令后按 requestId 回执一次，并把事件送到插件', async () => {
    const h = harness();
    const raw = canvasCommand('req-canvas-2', 'canvas.create');
    const command = parsePluginCommand(raw);
    expect(command).not.toBeNull();
    await executePluginCommand(command!, h.value);
    expect(h.emitted).toEqual([
      { event: CANVAS_COMMAND_EVENT, payload: { op: 'canvas.create', requestId: 'req-canvas-2' } },
    ]);
    expect(h.replies).toHaveLength(1);
    expect(h.replies[0]?.requestId).toBe('req-canvas-2');
  });

  it('canvas.list / canvas.create 处理完只回一条带 requestId 的状态事件', async () => {
    const listeners = new Map<string, ((payload: Record<string, unknown>) => void)[]>();
    const events: { event: string; payload: Record<string, unknown> }[] = [];
    const fs = {
      list: () => Promise.resolve([]),
      readText: () => Promise.resolve(''),
      writeText: () => Promise.resolve(),
      mkdir: () => Promise.resolve(),
      exists: () => Promise.resolve(false),
      size: () => Promise.resolve(0),
    };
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
      fs: () => fs,
    };
    const url = new URL('../../plugins/canvas/server/index.mjs', import.meta.url).href;
    const { default: applyCanvas } = (await import(url)) as {
      default: (ctx: unknown, resources: unknown) => Promise<unknown>;
    };
    await applyCanvas(ctx, { dataDir: 'C:/fake-canvas-data' });

    for (const [op, requestId] of [
      ['canvas.list', 'req-canvas-3'],
      ['canvas.create', 'req-canvas-4'],
    ] as const) {
      const before = events.length;
      for (const handler of listeners.get(CANVAS_COMMAND_EVENT) ?? []) {
        handler({ op, requestId, name: op === 'canvas.create' ? '新画布' : undefined });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const states = events.slice(before).filter((event) => event.event === CANVAS_STATE_EVENT);
      expect(states).toHaveLength(1);
      const state = states[0]?.payload['state'];
      expect(
        state && typeof state === 'object'
          ? (state as Record<string, unknown>)['requestId']
          : undefined,
      ).toBe(requestId);
    }
  });
});

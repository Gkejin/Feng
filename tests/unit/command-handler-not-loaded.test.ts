import { describe, expect, it, vi } from 'vitest';
import {
  ACP_COMMAND_EVENT,
  CANVAS_COMMAND_EVENT,
  type AnyPluginCommand,
  type CommandFailure,
  type PluginClientEntry,
  type PluginManifest,
} from '../../packages/contracts/src/index';
import { executePluginCommand, type CommandHandlerDeps } from '../../apps/base/src/command-handler';

function manifest(id: string, client: string): PluginManifest {
  return {
    id,
    title: id,
    server: 'server/index.js',
    client,
    provides: [],
    requires: [],
    slots: [],
    permissions: [],
  };
}

/** 清单里都装着；真正在跑的只有 LOADED 里的那几个，和 loader.loaded 对得上。 */
const MANIFESTS: readonly PluginManifest[] = [
  manifest('canvas', 'client/index.js'),
  manifest('acp-driver', 'client/index.js'),
  manifest('member-claude', ''),
];
const LOADED: readonly PluginClientEntry[] = [
  { pluginId: 'acp-driver', title: 'ACP', url: '/plugins/acp-driver/client/index.js' },
];

interface Reply {
  requestId: string;
  error?: CommandFailure;
}

function harness(loaded: readonly PluginClientEntry[] = LOADED) {
  const emitted: { event: string; payload: Record<string, unknown> }[] = [];
  const replies: Reply[] = [];
  const load = vi.fn(() => Promise.resolve());
  const unload = vi.fn(() => Promise.resolve());
  const value: CommandHandlerDeps = {
    manifests: () => MANIFESTS,
    emit: (event, payload) => {
      emitted.push({ event, payload });
    },
    load,
    unload,
    entries: () => loaded,
    reply: (_plugins, requestId, error) => {
      replies.push({ requestId, ...(error === undefined ? {} : { error }) });
    },
  };
  return { value, emitted, replies, load, unload };
}

function canvasCommand(pluginId: string, requestId: string): AnyPluginCommand {
  return {
    type: 'plugin:event',
    pluginId,
    requestId,
    event: CANVAS_COMMAND_EVENT,
    payload: { op: 'canvas.list', requestId },
  };
}

function acpCommand(pluginId: string, requestId: string): AnyPluginCommand {
  return { type: 'acp:command', pluginId, requestId, payload: { op: 'acp.list' } };
}

describe('基座命令：目标插件没加载就回 PLUGIN_NOT_LOADED', () => {
  it('插件在清单里但没加载，命令按失败回包，不再无条件当成功', async () => {
    const h = harness();
    await executePluginCommand(canvasCommand('canvas', 'req-not-loaded'), h.value);

    expect(h.replies).toEqual([
      {
        requestId: 'req-not-loaded',
        error: {
          code: 'PLUGIN_NOT_LOADED',
          message: '插件「canvas」还没加载，命令没送到，先启动它再重试。',
        },
      },
    ]);
    expect(h.emitted).toHaveLength(0);
  });

  it('没加载的插件回包只带 requestId，不再让界面干等十五秒', async () => {
    const h = harness();
    await executePluginCommand(canvasCommand('canvas', 'req-once'), h.value);
    await executePluginCommand(canvasCommand('canvas', 'req-once-2'), h.value);

    expect(h.replies.map((reply) => reply.requestId)).toEqual(['req-once', 'req-once-2']);
    expect(h.emitted).toHaveLength(0);
  });

  it('acp:command 发给没加载的插件也回 PLUGIN_NOT_LOADED', async () => {
    const h = harness();
    await executePluginCommand(acpCommand('canvas', 'req-acp'), h.value);

    expect(h.replies[0]?.error?.code).toBe('PLUGIN_NOT_LOADED');
    expect(h.replies[0]?.error?.message).toContain('canvas');
    expect(h.emitted).toHaveLength(0);
  });

  it('已加载的插件照旧把事件送到，并按 requestId 回一条无错状态', async () => {
    const h = harness();
    await executePluginCommand(acpCommand('acp-driver', 'req-loaded'), h.value);

    expect(h.emitted).toEqual([
      {
        event: ACP_COMMAND_EVENT,
        payload: {
          op: 'acp.list',
          type: ACP_COMMAND_EVENT,
          pluginId: 'acp-driver',
          requestId: 'req-loaded',
        },
      },
    ]);
    expect(h.replies).toEqual([{ requestId: 'req-loaded' }]);
  });

  it('没声明界面的插件不在 entries 里，不误判成没加载', async () => {
    const h = harness();
    await executePluginCommand(
      {
        type: 'plugin:event',
        pluginId: 'member-claude',
        requestId: 'req-no-ui',
        event: CANVAS_COMMAND_EVENT,
        payload: { op: 'ping' },
      },
      h.value,
    );

    expect(h.replies).toEqual([{ requestId: 'req-no-ui' }]);
    expect(h.emitted).toHaveLength(1);
  });

  it('清单外的插件仍是 PLUGIN_NOT_FOUND，两种失败分得开', async () => {
    const h = harness();
    await executePluginCommand(canvasCommand('not-installed', 'req-missing'), h.value);

    expect(h.replies[0]?.error?.code).toBe('PLUGIN_NOT_FOUND');
    expect(h.replies[0]?.error?.message).toContain('not-installed');
    expect(h.emitted).toHaveLength(0);
  });

  it('plugin:load 对没加载的插件照常放行，交给 loader 装', async () => {
    const h = harness();
    await executePluginCommand(
      { type: 'plugin:load', pluginId: 'canvas', requestId: 'req-load' },
      h.value,
    );

    expect(h.load).toHaveBeenCalledWith(MANIFESTS, 'canvas');
    expect(h.replies).toEqual([{ requestId: 'req-load' }]);
  });
});

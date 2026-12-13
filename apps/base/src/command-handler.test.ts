import {
  AppError,
  type CommandFailure,
  type PluginClientEntry,
  type PluginManifest,
} from '@feng/contracts';
import { describe, expect, it, vi } from 'vitest';
import { executePluginCommand, toCommandFailure, type CommandHandlerDeps } from './command-handler';
import { createLog } from './log';

const PLUGINS: readonly PluginClientEntry[] = [
  { pluginId: 'sample-panel', title: '示例面板', url: '/plugins/sample-panel/client/index.js' },
];

const MANIFESTS: readonly PluginManifest[] = [
  {
    id: 'sample-panel',
    title: '示例面板',
    server: 'server/index.js',
    client: 'client/index.js',
    provides: [],
    requires: [],
    slots: [],
    permissions: [],
  },
];

interface Reply {
  plugins: readonly PluginClientEntry[];
  requestId: string;
  error?: CommandFailure;
}

function deps(overrides: Partial<CommandHandlerDeps> = {}) {
  const lines: string[] = [];
  const replies: Reply[] = [];
  const load = vi.fn(() => Promise.resolve());
  const unload = vi.fn(() => Promise.resolve());
  const value: CommandHandlerDeps = {
    manifests: () => MANIFESTS,
    emit: () => undefined,
    load,
    unload,
    entries: () => PLUGINS,
    loadedPluginIds: () => new Set(MANIFESTS.map((manifest) => manifest.id)),
    reply: (plugins, requestId, error) => {
      replies.push({ plugins, requestId, ...(error === undefined ? {} : { error }) });
    },
    logger: createLog((line) => lines.push(line)),
    ...overrides,
  };
  return { lines, replies, load, unload, value };
}

describe('基座插件命令处理', () => {
  it('卸载失败仍按 requestId 回状态，失败原因经脱敏后带给壳', async () => {
    const secret = 'sk-TESTABCDEF123456';
    const harness = deps({
      unload: vi.fn(() => Promise.reject(new Error(`插件坏了：${secret}`))),
    });

    await expect(
      executePluginCommand(
        { type: 'plugin:unload', pluginId: 'sample-panel', requestId: 'req-fail' },
        harness.value,
      ),
    ).resolves.toBeUndefined();

    expect(harness.replies).toHaveLength(1);
    expect(harness.replies[0]?.requestId).toBe('req-fail');
    expect(harness.replies[0]?.plugins).toEqual(PLUGINS);
    expect(harness.replies[0]?.error?.code).toBe('COMMAND_FAILED');
    expect(harness.replies[0]?.error?.message).not.toContain(secret);
    expect(harness.lines.join('\n')).toContain('sample-panel');
    expect(harness.lines.join('\n')).not.toContain(secret);
  });

  it('白名单外插件按失败回包，不再静默当成功', async () => {
    const harness = deps();
    await executePluginCommand(
      { type: 'plugin:unload', pluginId: 'not-installed', requestId: 'req-missing' },
      harness.value,
    );
    expect(harness.replies[0]?.requestId).toBe('req-missing');
    expect(harness.replies[0]?.error?.code).toBe('PLUGIN_NOT_FOUND');
    expect(harness.replies[0]?.error?.message).toContain('not-installed');
  });

  it('成功路径按 requestId 回状态且不带错误', async () => {
    const harness = deps();
    await executePluginCommand(
      { type: 'plugin:load', pluginId: 'sample-panel', requestId: 'req-ok' },
      harness.value,
    );
    expect(harness.load).toHaveBeenCalledWith(MANIFESTS, 'sample-panel');
    expect(harness.replies).toEqual([{ plugins: PLUGINS, requestId: 'req-ok' }]);
  });

  it('装载返回 null（停用清单）按失败回包并写原因', async () => {
    const harness = deps({ load: vi.fn(() => Promise.resolve(null)) });
    await executePluginCommand(
      { type: 'plugin:load', pluginId: 'sample-panel', requestId: 'req-disabled' },
      harness.value,
    );
    expect(harness.replies).toHaveLength(1);
    expect(harness.replies[0]?.requestId).toBe('req-disabled');
    expect(harness.replies[0]?.error?.code).toBe('PLUGIN_LOAD_FAILED');
    expect(harness.replies[0]?.error?.message).toContain('sample-panel');
    expect(harness.lines.join('\n')).toContain('PLUGIN_LOAD_FAILED');
  });

  it('两条 plugin:load 并发只装一份', async () => {
    // 模拟 main.ts 的 syncChain：串行排队 + loader 的重复装载保护。
    let tail: Promise<unknown> = Promise.resolve();
    let copies = 0;
    let running = false;
    const load = vi.fn((): Promise<unknown> => {
      const task = tail.then(async () => {
        if (running) {
          return { pluginId: 'sample-panel' }; // loader 返回已在跑的那份，不再造第二份
        }
        running = true;
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
        copies += 1;
        return { pluginId: 'sample-panel' };
      });
      tail = task;
      return task;
    });
    const harness = deps({ load });
    await Promise.all([
      executePluginCommand(
        { type: 'plugin:load', pluginId: 'sample-panel', requestId: 'r1' },
        harness.value,
      ),
      executePluginCommand(
        { type: 'plugin:load', pluginId: 'sample-panel', requestId: 'r2' },
        harness.value,
      ),
    ]);
    expect(load).toHaveBeenCalledTimes(2);
    expect(copies).toBe(1);
    expect(harness.replies).toHaveLength(2);
    expect(harness.replies.every((reply) => reply.error === undefined)).toBe(true);
  });

  it('AppError 的码和文案都保留到失败回包', () => {
    expect(toCommandFailure(new AppError('UNLOAD_BLOCKED', '还有成员在用'))).toEqual({
      code: 'UNLOAD_BLOCKED',
      message: '还有成员在用',
    });
  });
});

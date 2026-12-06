import { describe, expect, it } from 'vitest';
import {
  TASK_BOARD_COMMAND_EVENT,
  type AnyPluginCommand,
  type CommandFailure,
  type PluginClientEntry,
  type PluginManifest,
} from '../../packages/contracts/src/index';
import { executePluginCommand, type CommandHandlerDeps } from '../../apps/base/src/command-handler';
import { createLog } from '../../apps/base/src/log';

const MANIFESTS: readonly PluginManifest[] = [
  {
    id: 'task-board',
    title: '任务中心',
    server: 'server/index.js',
    client: 'client/index.js',
    provides: [],
    requires: [],
    slots: [],
    permissions: [],
  },
];

const ENTRIES: readonly PluginClientEntry[] = [
  { pluginId: 'task-board', title: '任务中心', url: '/plugins/task-board/client/index.js' },
];

/** 插件处理函数同步忙等：emit 返回之前事件循环一直被占着，和真卡住时一样。 */
function busy(ms: number): void {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline) {
    // 故意空转，占住事件循环。
  }
}

interface Reply {
  requestId: string;
  error?: CommandFailure;
}

function harness(busyMs: number) {
  const lines: string[] = [];
  const replies: Reply[] = [];
  const value: CommandHandlerDeps = {
    manifests: () => MANIFESTS,
    emit: () => {
      busy(busyMs);
    },
    load: () => Promise.resolve(),
    unload: () => Promise.resolve(),
    entries: () => ENTRIES,
    loadedPluginIds: () => new Set(['task-board']),
    reply: (_plugins, requestId, error) => {
      replies.push({ requestId, ...(error === undefined ? {} : { error }) });
    },
    logger: createLog((line) => lines.push(line)),
  };
  return { value, lines, replies };
}

function eventCommand(requestId: string): AnyPluginCommand {
  return {
    type: 'plugin:event',
    pluginId: 'task-board',
    requestId,
    event: TASK_BOARD_COMMAND_EVENT,
    payload: { op: 'task.board.list', action: 'refresh', requestId },
  };
}

describe('基座记慢的插件命令', () => {
  it('插件同步忙 600 毫秒：日志记一行警告，带插件、事件名、op、action 和耗时', async () => {
    const h = harness(600);
    await executePluginCommand(eventCommand('req-slow'), h.value);

    expect(h.lines).toHaveLength(1);
    const line = h.lines[0] ?? '';
    expect(line).toContain('WARN');
    expect(line).toContain('[base:command]');
    expect(line).toContain('task-board');
    expect(line).toContain(TASK_BOARD_COMMAND_EVENT);
    expect(line).toContain('op=task.board.list');
    expect(line).toContain('action=refresh');
    // 耗时要真记下来（忙等 600 毫秒，写出的数不会小于 600）。
    const elapsed = /用了 (\d+) 毫秒/.exec(line)?.[1];
    expect(elapsed).toBeDefined();
    expect(Number(elapsed)).toBeGreaterThanOrEqual(600);
    // 只是慢，命令照常按成功回包。
    expect(h.replies).toEqual([{ requestId: 'req-slow' }]);
  });

  it('插件同步忙 100 毫秒：不到 500 毫秒，不记警告', async () => {
    const h = harness(100);
    await executePluginCommand(eventCommand('req-fast'), h.value);

    expect(h.lines).toEqual([]);
    expect(h.replies).toEqual([{ requestId: 'req-fast' }]);
  });
});

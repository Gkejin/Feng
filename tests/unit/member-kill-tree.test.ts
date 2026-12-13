import { describe, expect, it } from 'vitest';
import {
  agentSpawnOptions as claudeSpawnOptions,
  terminateProcessTree as terminateClaudeTree,
} from '../../plugins/member-claude/agent/acp-agent.mjs';
import {
  agentSpawnOptions as fengSpawnOptions,
  terminateProcessTree as terminateFengTree,
} from '../../plugins/member-feng/agent/acp-agent.mjs';

type TerminateTree = typeof terminateClaudeTree;
type SpawnOptions = typeof claudeSpawnOptions;

const members: readonly {
  readonly name: string;
  readonly terminate: TerminateTree;
  readonly spawnOptions: SpawnOptions;
}[] = [
  { name: 'claude', terminate: terminateClaudeTree, spawnOptions: claudeSpawnOptions },
  { name: 'feng', terminate: terminateFengTree, spawnOptions: fengSpawnOptions },
];

describe.each(members)('$name 成员结束进程', ({ terminate, spawnOptions }) => {
  it('Linux 按进程组发信号，强杀也是同一组', () => {
    const calls: { target: number; signal: string }[] = [];
    const kill = (target: number, signal: string): void => {
      calls.push({ target, signal });
    };
    const soft = terminate('linux', 4321, { kill });
    expect(soft).toEqual({ command: 'signal', target: -4321, signal: 'SIGTERM' });

    const hard = terminate('linux', 4321, { signal: 'SIGKILL', kill });
    expect(hard).toEqual({ command: 'signal', target: -4321, signal: 'SIGKILL' });
    expect(calls).toEqual([
      { target: -4321, signal: 'SIGTERM' },
      { target: -4321, signal: 'SIGKILL' },
    ]);
  });

  it('macOS 也按进程组发信号', () => {
    const calls: { target: number; signal: string }[] = [];
    terminate('darwin', 77, {
      kill: (target, signal) => {
        calls.push({ target, signal });
      },
    });
    expect(calls).toEqual([{ target: -77, signal: 'SIGTERM' }]);
  });

  it('Windows 照旧 taskkill /T /F，不发负 pid', () => {
    const spawnCalls: {
      command: string;
      args: readonly string[];
      options: Record<string, unknown>;
    }[] = [];
    const killCalls: { target: number; signal: string }[] = [];
    const result = terminate('win32', 4321, {
      spawnSync: (command, args, options) => {
        spawnCalls.push({ command, args, options });
        return { status: 0 };
      },
      kill: (target, signal) => {
        killCalls.push({ target, signal });
      },
    });
    expect(spawnCalls).toEqual([
      {
        command: 'taskkill',
        args: ['/pid', '4321', '/T', '/F'],
        options: { stdio: 'ignore', windowsHide: true },
      },
    ]);
    expect(result).toEqual({ command: 'taskkill', pid: 4321 });
    expect(killCalls).toEqual([]);
  });

  it('非 Windows 起进程时开新进程组，Windows 的选项不变', () => {
    expect(spawnOptions('linux', { cwd: '/tmp/work' })).toEqual({
      cwd: '/tmp/work',
      detached: true,
    });
    expect(spawnOptions('darwin', { cwd: '/tmp/work' })).toEqual({
      cwd: '/tmp/work',
      detached: true,
    });
    const win = spawnOptions('win32', { cwd: 'C:\\work', windowsHide: true });
    expect(win).toEqual({ cwd: 'C:\\work', windowsHide: true });
    expect(Object.prototype.hasOwnProperty.call(win, 'detached')).toBe(false);
  });
});

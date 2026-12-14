import { execPath } from 'node:process';
import { describe, expect, it } from 'vitest';

const modulePath = String('../../plugins/session-cleanup/server/index.mjs');
const {
  CLEANUP_TIMEOUT_MS,
  SCRIPT_NOT_SET_MESSAGE,
  SESSION_CLEANUP_COMMAND_EVENT,
  SESSION_CLEANUP_STATE_EVENT,
  createProcessExecutor,
  default: applySessionCleanup,
} = (await import(modulePath)) as unknown as {
  CLEANUP_TIMEOUT_MS: number;
  SCRIPT_NOT_SET_MESSAGE: string;
  SESSION_CLEANUP_COMMAND_EVENT: string;
  SESSION_CLEANUP_STATE_EVENT: string;
  createProcessExecutor: (exec: {
    run: (
      program: string,
      args: readonly string[],
      options: { timeoutMs?: number; env?: Record<string, string | undefined> },
    ) => Promise<{
      stdout?: string;
      stderr?: string;
      code?: number;
      timedOut?: boolean;
    }>;
  }) => (
    program: string,
    args: readonly string[],
    options?: { timeoutMs?: number },
  ) => Promise<{
    stdout: string;
    stderr: string;
    exitCode: number;
    timedOut: boolean;
  }>;
  default: (ctx: unknown, resources: unknown, deps: { executor: unknown }) => Promise<void> | void;
};

interface Call {
  program: string;
  args: string[];
  options: { timeoutMs: number };
}
interface Harness {
  calls: Call[];
  states: Record<string, unknown>[];
  reads: string[];
  dispatch(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
}
const SCRIPT = 'D:/临时/清理辅助蜂群会话.cjs';
const DATA_DIR = 'D:/临时/风数据/session-cleanup';

function makeHarness(
  stdoutFor: (args: readonly string[]) => string,
  failure?: { stderr: string; exitCode: number; timedOut: boolean },
  services: Record<string, unknown> = {},
): Harness {
  const listeners = new Map<string, Set<(p: Record<string, unknown>) => unknown>>();
  const states: Record<string, unknown>[] = [];
  const calls: Call[] = [];
  const reads: string[] = [];
  const ctx: Record<string, unknown> = {
    fs: () => ({
      exists: () => Promise.resolve(false),
      readText: (p: string) => {
        reads.push(p);
        return Promise.resolve(JSON.stringify({ script: SCRIPT }));
      },
    }),
    on(event: string, listener: (p: Record<string, unknown>) => unknown) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => {
        set.delete(listener);
      };
    },
    emit(event: string, payload: Record<string, unknown>) {
      if (event === SESSION_CLEANUP_STATE_EVENT) states.push(payload);
    },
    effect(cb: () => (() => void) | void) {
      const stop = cb();
      return typeof stop === 'function' ? stop : () => undefined;
    },
    ...services,
  };
  const executor = (program: string, args: readonly string[], options: { timeoutMs: number }) => {
    calls.push({ program, args: [...args], options: { ...options } });
    return Promise.resolve({
      stdout: stdoutFor(args),
      stderr: failure?.stderr ?? '',
      exitCode: failure?.exitCode ?? 0,
      timedOut: failure?.timedOut ?? false,
    });
  };
  void applySessionCleanup(ctx, { dataDir: DATA_DIR }, { executor });
  return {
    calls,
    states,
    reads,
    async dispatch(payload) {
      await Promise.all(
        [...(listeners.get(SESSION_CLEANUP_COMMAND_EVENT) ?? [])].map((l) => l(payload)),
      );
      const last = states.at(-1);
      if (last === undefined) throw new Error('没有发出 session-cleanup/state');
      return last;
    },
  };
}

function planLine(id: string, cli = 'codebuddy'): string {
  return JSON.stringify({
    家名: cli,
    会话编号: id,
    状态: '可清理',
    动作: 'delete',
    原因: '',
    路径: ['C:/临时/会话.jsonl'],
  });
}
function keepLine(id: string, cli = '风', reason = '最近 15 分钟有改动，还在跑'): string {
  return JSON.stringify({
    家名: cli,
    会话编号: id,
    状态: '在跑',
    动作: 'skip',
    原因: reason,
    路径: [],
  });
}

describe('辅助蜂群会话清理插件后端', () => {
  it('list 解析 --list --json 的每行结果', async () => {
    const harness = makeHarness(
      () => JSON.stringify({ 家名: '风', 会话编号: 's-1', 状态: '可清理' }) + '\n坏行不算\n',
    );
    const state = await harness.dispatch({ op: 'list' });
    expect(state['ok']).toBe(true);
    expect(state['message']).toBe('列了 1 条会话');
    expect(state['sessions']).toEqual([
      expect.objectContaining({ id: 's-1', cli: '风', status: '可清理' }),
    ]);
    expect(harness.calls).toEqual([
      {
        program: execPath,
        args: [SCRIPT, '--list', '--json'],
        options: { timeoutMs: CLEANUP_TIMEOUT_MS },
      },
    ]);
  });

  it('脚本没跑成：报错只留第一行，超时写几秒没跑完', async () => {
    const broken = makeHarness(() => '', {
      stderr: 'Error: Cannot find module x\n    at Module',
      exitCode: 1,
      timedOut: false,
    });
    expect((await broken.dispatch({ op: 'list' }))['message']).toBe(
      '自动清理没能完成（原因：Error: Cannot find module x）',
    );
    const slow = makeHarness(() => '', {
      stderr: '',
      exitCode: -1,
      timedOut: true,
    });
    expect((await slow.dispatch({ op: 'list' }))['message']).toBe(
      '自动清理没能完成（原因：30 秒没跑完）',
    );
  });

  it('没设置脚本位置时提示，不跑执行器', async () => {
    const listeners = new Map<string, Set<(p: Record<string, unknown>) => unknown>>();
    const states: Record<string, unknown>[] = [];
    const ctx = {
      fs: () => ({
        exists: () => Promise.resolve(false),
        readText: () => Promise.reject(new Error('没有设置')),
      }),
      on: (e: string, l: (p: Record<string, unknown>) => unknown) => {
        listeners.set(e, new Set([l]));
        return () => undefined;
      },
      emit: (e: string, p: Record<string, unknown>) => {
        if (e === SESSION_CLEANUP_STATE_EVENT) states.push(p);
      },
      effect: (cb: () => (() => void) | void) => {
        cb();
        return () => undefined;
      },
    };
    const calls: Call[] = [];
    void applySessionCleanup(
      ctx,
      { dataDir: DATA_DIR },
      {
        executor: (p: string, a: readonly string[], o: { timeoutMs: number }) => {
          calls.push({ program: p, args: [...a], options: o });
          return Promise.resolve({
            stdout: '',
            stderr: '',
            exitCode: 0,
            timedOut: false,
          });
        },
      },
    );
    await Promise.all(
      [...(listeners.get(SESSION_CLEANUP_COMMAND_EVENT) ?? [])].map((l) => l({ op: 'cleanAll' })),
    );
    expect(states.at(-1)).toMatchObject({
      ok: false,
      message: SCRIPT_NOT_SET_MESSAGE,
    });
    expect(calls).toEqual([]);
  });

  it('cleanAll 演示只要计划，不调成员、不划清单', async () => {
    const deleted: unknown[][] = [];
    const harness = makeHarness(
      (args) => (args.includes('--plan') ? planLine('s-1', '风') + '\n' + keepLine('s-2') : ''),
      undefined,
      {
        'member-feng:service': {
          deleteSessions: (items: unknown[]) => {
            deleted.push(items);
            return Promise.resolve([{ id: 's-1', ok: true, error: '' }]);
          },
        },
      },
    );
    const state = await harness.dispatch({ op: 'cleanAll' });
    expect(state['ok']).toBe(true);
    expect(state['confirmed']).toBe(false);
    expect(state['plan']).toEqual([expect.objectContaining({ id: 's-1', action: 'delete' })]);
    expect(state['deleted']).toEqual([]);
    expect(deleted).toEqual([]);
    expect(harness.calls).toEqual([
      {
        program: execPath,
        args: [SCRIPT, '--plan', '--json'],
        options: { timeoutMs: CLEANUP_TIMEOUT_MS },
      },
    ]);
  });

  it('cleanAll 带 confirm：拿计划调成员服务、--forget 删成的，留下的按原因进结果', async () => {
    const deleted: unknown[][] = [];
    const harness = makeHarness(
      (args) =>
        args.includes('--forget')
          ? ''
          : planLine('s-1', '风') + '\n' + planLine('s-9', 'Antigravity') + '\n' + keepLine('s-2'),
      undefined,
      {
        'member-feng:service': {
          deleteSessions: (items: unknown[]) => {
            deleted.push(items);
            return Promise.resolve([{ id: 's-1', ok: true, error: '' }]);
          },
        },
        'member-antigravity:service': {
          deleteSessions: (items: unknown[]) => {
            deleted.push(items);
            return Promise.resolve([{ id: 's-9', ok: false, error: '命令没装' }]);
          },
        },
      },
    );
    const state = await harness.dispatch({ op: 'cleanAll', confirm: true });
    expect(state['ok']).toBe(true);
    expect(state['message']).toBe('已清理 1 个会话');
    expect(deleted).toEqual([[{ sessionId: 's-1' }], [{ id: 's-9' }]]);
    expect(state['deleted']).toEqual([
      expect.objectContaining({ id: 's-1', cli: '风', action: 'delete' }),
    ]);
    expect(
      (state['sessions'] as Record<string, unknown>[]).find((r) => r['id'] === 's-9'),
    ).toMatchObject({ action: 'skip', reason: '命令没装' });
    expect(harness.calls.map((c) => c.args)).toEqual([
      [SCRIPT, '--plan', '--json'],
      [SCRIPT, '--forget', 's-1'],
    ]);
  });

  it('cleanSome 带会话编号列表，演示与确认都只拿计划', async () => {
    const harness = makeHarness(() => planLine('s-7', '风'), undefined, {
      'member-feng:service': {
        deleteSessions: () => Promise.resolve([{ id: 's-7', ok: true, error: '' }]),
      },
    });
    await harness.dispatch({ op: 'cleanSome', sessionIds: ['s-7'] });
    const state = await harness.dispatch({
      op: 'cleanSome',
      sessionIds: ['s-7'],
      confirm: true,
    });
    expect(state['deleted']).toEqual([expect.objectContaining({ id: 's-7' })]);
    expect(harness.calls.map((c) => c.args)).toEqual([
      [SCRIPT, 's-7', '--json', '--plan'],
      [SCRIPT, 's-7', '--json', '--plan'],
      [SCRIPT, '--forget', 's-7'],
    ]);
  });

  it('真机执行器给子进程带上 ELECTRON_RUN_AS_NODE=1 与 PAI_CLEAN_SKIP_TEMP=1', async () => {
    const received: {
      program: string;
      args: readonly string[];
      env?: Record<string, string | undefined> | undefined;
    }[] = [];
    const executor = createProcessExecutor({
      run: (program, args, options) => {
        received.push({ program, args, env: options.env });
        return Promise.resolve({
          stdout: '',
          stderr: '',
          code: 0,
          timedOut: false,
        });
      },
    });
    await executor(execPath, [SCRIPT, '--list', '--json']);
    expect(received).toHaveLength(1);
    expect(received[0]?.env?.['ELECTRON_RUN_AS_NODE']).toBe('1');
    expect(received[0]?.env?.['PAI_CLEAN_SKIP_TEMP']).toBe('1');
  });
});

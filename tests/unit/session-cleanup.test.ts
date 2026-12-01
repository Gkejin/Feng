import { execPath } from 'node:process';
import { describe, expect, it } from 'vitest';

const sessionCleanupModulePath = String('../../plugins/session-cleanup/server/index.mjs');
const {
  CLEANUP_TIMEOUT_MS,
  SCRIPT_NOT_SET_MESSAGE,
  SESSION_CLEANUP_COMMAND_EVENT,
  SESSION_CLEANUP_STATE_EVENT,
  default: applySessionCleanup,
} = (await import(sessionCleanupModulePath)) as unknown as {
  CLEANUP_TIMEOUT_MS: number;
  SCRIPT_NOT_SET_MESSAGE: string;
  SESSION_CLEANUP_COMMAND_EVENT: string;
  SESSION_CLEANUP_STATE_EVENT: string;
  default: (
    ctx: CleanupContext,
    resources: { dataDir: string },
    dependencies: { executor: FakeExecutor },
  ) => Promise<void> | void;
};

type Listener = (payload: Record<string, unknown>) => unknown;

interface ExecutorCall {
  program: string;
  args: string[];
  options: { timeoutMs: number };
}

type FakeExecutor = (
  program: string,
  args: readonly string[],
  options: { timeoutMs: number },
) => Promise<{ stdout: string; stderr: string; exitCode: number; timedOut: boolean }>;

interface CleanupContext {
  fs(): {
    exists(path: string): Promise<boolean>;
    readText(path: string): Promise<string>;
  };
  on(event: string, listener: Listener): () => void;
  emit(event: string, payload: Record<string, unknown>): void;
  effect(callback: () => (() => void) | void, label?: string): () => void;
}

interface Harness {
  calls: ExecutorCall[];
  states: Record<string, unknown>[];
  reads: string[];
  dispatch(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
}

const SCRIPT = 'D:/临时/清理辅助蜂群会话.cjs';
const DATA_DIR = 'D:/临时/风数据/session-cleanup';

function makeHarness(
  settingsText: string | null,
  stdoutFor: (args: readonly string[]) => string,
  failure?: { stderr: string; exitCode: number; timedOut: boolean },
): Harness {
  const listeners = new Map<string, Set<Listener>>();
  const states: Record<string, unknown>[] = [];
  const calls: ExecutorCall[] = [];
  const reads: string[] = [];
  const ctx: CleanupContext = {
    fs() {
      return {
        exists: () => Promise.resolve(false),
        readText(path) {
          reads.push(path);
          if (settingsText === null) {
            return Promise.reject(new Error('没有设置文件'));
          }
          return Promise.resolve(settingsText);
        },
      };
    },
    on(event, listener) {
      const set = listeners.get(event) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(event, set);
      return () => {
        set.delete(listener);
      };
    },
    emit(event, payload) {
      if (event === SESSION_CLEANUP_STATE_EVENT) {
        states.push(payload);
      }
    },
    effect(callback) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  const executor: FakeExecutor = (program, args, options) => {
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
      const pending = [...(listeners.get(SESSION_CLEANUP_COMMAND_EVENT) ?? [])].map((listener) =>
        listener(payload),
      );
      await Promise.all(pending);
      const last = states.at(-1);
      if (last === undefined) {
        throw new Error('没有发出 session-cleanup/state');
      }
      return last;
    },
  };
}

function listLine(id: string): string {
  return JSON.stringify({
    家名: 'codebuddy',
    会话编号: id,
    登记时间: '2026-11-19 20:00',
    最后改动时间: '3 分钟前',
    占用大小: '2 KB',
    字节: 2048,
    状态: '可清理',
    路径: ['C:/临时/会话.jsonl'],
  });
}

function planLine(id: string): string {
  return JSON.stringify({
    家名: 'codebuddy',
    会话编号: id,
    状态: '可清理',
    动作: 'delete',
    原因: '',
    路径: ['C:/临时/会话.jsonl'],
  });
}

describe('辅助蜂群会话清理插件后端', () => {
  it('list 解析 --list --json 的每行结果', async () => {
    const harness = makeHarness(
      JSON.stringify({ script: SCRIPT }),
      () => `${listLine('s-1')}\n${listLine('s-2')}\n坏行不算\n`,
    );

    const state = await harness.dispatch({ op: 'list' });

    expect(state['ok']).toBe(true);
    expect(state['message']).toBe('列了 2 条会话');
    expect(state['sessions']).toEqual([
      {
        id: 's-1',
        cli: 'codebuddy',
        status: '可清理',
        registeredAt: '2026-11-19 20:00',
        lastModified: '3 分钟前',
        size: '2 KB',
        bytes: 2048,
        action: '',
        reason: '',
        paths: ['C:/临时/会话.jsonl'],
      },
      {
        id: 's-2',
        cli: 'codebuddy',
        status: '可清理',
        registeredAt: '2026-11-19 20:00',
        lastModified: '3 分钟前',
        size: '2 KB',
        bytes: 2048,
        action: '',
        reason: '',
        paths: ['C:/临时/会话.jsonl'],
      },
    ]);
    expect(harness.reads).toEqual([`${DATA_DIR}/设置.json`]);
    expect(harness.calls).toEqual([
      {
        program: execPath,
        args: [SCRIPT, '--list', '--json'],
        options: { timeoutMs: CLEANUP_TIMEOUT_MS },
      },
    ]);
    expect(CLEANUP_TIMEOUT_MS).toBe(30_000);
  });

  it('脚本没跑成：界面只拿报错第一行，超时写几秒没跑完', async () => {
    const settings = JSON.stringify({ script: SCRIPT });
    const broken = makeHarness(settings, () => '', {
      stderr: 'Error: Cannot find module x\n    at Module._resolveFilename (node:internal)\n',
      exitCode: 1,
      timedOut: false,
    });
    expect((await broken.dispatch({ op: 'list' }))['message']).toBe(
      '自动清理没能完成（原因：Error: Cannot find module x）',
    );
    const slow = makeHarness(settings, () => '', { stderr: '', exitCode: -1, timedOut: true });
    expect((await slow.dispatch({ op: 'list' }))['message']).toBe(
      '自动清理没能完成（原因：30 秒没跑完）',
    );
  });

  it('没设置脚本位置时提示，不跑执行器', async () => {
    const harness = makeHarness(null, () => planLine('s-1'));

    const state = await harness.dispatch({ op: 'cleanAll' });

    expect(state['ok']).toBe(false);
    expect(state['message']).toBe(SCRIPT_NOT_SET_MESSAGE);
    expect(harness.calls).toEqual([]);
  });

  it('cleanAll 没带 confirm 只跑 --dry-run，会删的列表进结果', async () => {
    const harness = makeHarness(JSON.stringify({ script: SCRIPT }), (args) =>
      args.includes('--dry-run') ? planLine('s-1') : planLine('s-9'),
    );

    const state = await harness.dispatch({ op: 'cleanAll' });

    expect(state['ok']).toBe(true);
    expect(state['confirmed']).toBe(false);
    expect(state['plan']).toEqual([expect.objectContaining({ id: 's-1', action: 'delete' })]);
    expect(state['deleted']).toEqual([]);
    expect(harness.calls).toEqual([
      {
        program: execPath,
        args: [SCRIPT, '--clean', '--json', '--dry-run'],
        options: { timeoutMs: CLEANUP_TIMEOUT_MS },
      },
    ]);
  });

  it('cleanAll 带 confirm 才跑真删，调用记录只有演示和真删两次', async () => {
    const harness = makeHarness(JSON.stringify({ script: SCRIPT }), () => planLine('s-1'));

    const preview = await harness.dispatch({ op: 'cleanAll' });
    const confirmed = await harness.dispatch({ op: 'cleanAll', confirm: true });

    expect(preview['confirmed']).toBe(false);
    expect(confirmed['confirmed']).toBe(true);
    expect(confirmed['ok']).toBe(true);
    expect(confirmed['plan']).toEqual([]);
    expect(confirmed['deleted']).toEqual([
      expect.objectContaining({ id: 's-1', action: 'delete' }),
    ]);
    expect(harness.calls).toEqual([
      {
        program: execPath,
        args: [SCRIPT, '--clean', '--json', '--dry-run'],
        options: { timeoutMs: CLEANUP_TIMEOUT_MS },
      },
      {
        program: execPath,
        args: [SCRIPT, '--clean', '--json'],
        options: { timeoutMs: CLEANUP_TIMEOUT_MS },
      },
    ]);
  });

  it('cleanSome 带会话编号列表，确认前后调用参数照样只多一个 --dry-run', async () => {
    const harness = makeHarness(JSON.stringify({ script: SCRIPT }), () => planLine('s-7'));

    await harness.dispatch({ op: 'cleanSome', sessionIds: ['s-7', 's-8'] });
    const state = await harness.dispatch({
      op: 'cleanSome',
      sessionIds: ['s-7', 's-8'],
      confirm: true,
    });

    expect(state['ok']).toBe(true);
    expect(state['deleted']).toEqual([expect.objectContaining({ id: 's-7', action: 'delete' })]);
    expect(harness.calls).toEqual([
      {
        program: execPath,
        args: [SCRIPT, 's-7', 's-8', '--json', '--dry-run'],
        options: { timeoutMs: CLEANUP_TIMEOUT_MS },
      },
      {
        program: execPath,
        args: [SCRIPT, 's-7', 's-8', '--json'],
        options: { timeoutMs: CLEANUP_TIMEOUT_MS },
      },
    ]);
  });
});

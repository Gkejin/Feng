import { execPath } from 'node:process';
import { describe, expect, it } from 'vitest';

const modulePath = String('../../plugins/session-cleanup/server/index.mjs');
const { CLEANUP_TIMEOUT_MS, default: applySessionCleanup } = (await import(
  modulePath
)) as unknown as {
  CLEANUP_TIMEOUT_MS: number;
  default: (ctx: unknown, resources: unknown, deps: { executor: unknown }) => void;
};

interface Call {
  program: string;
  args: string[];
  options: { timeoutMs: number };
}

const SCRIPT = 'D:/临时/清理辅助蜂群会话.cjs';
const DATA_DIR = 'D:/临时/风数据/session-cleanup';
const GROUP_DELETED_EVENT = 'groups/session-deleted';

function planLine(id: string): string {
  return JSON.stringify({
    家名: '风',
    会话编号: id,
    状态: '可清理',
    动作: 'delete',
    原因: '',
    路径: ['C:/临时/会话.jsonl'],
  });
}
function keepLine(id: string, reason: string): string {
  return JSON.stringify({
    家名: '风',
    会话编号: id,
    状态: '在跑',
    动作: 'skip',
    原因: reason,
    路径: [],
  });
}

function makeHarness() {
  const listeners = new Map<string, Set<(p: Record<string, unknown>) => unknown>>();
  const calls: Call[] = [];
  const states: Record<string, unknown>[] = [];
  const disposers: (() => void)[] = [];
  const deleted: unknown[][] = [];
  // 清理清单：这个群派出去两条，别的群一条，老条目一条没有 groupSessionId。
  const registry: Record<string, { cli: string; groupSessionId: string }> = {
    's-run': { cli: '风', groupSessionId: 'G-1' },
    's-gone': { cli: '风', groupSessionId: 'G-1' },
    's-other': { cli: '风', groupSessionId: 'G-2' },
    's-old': { cli: '风', groupSessionId: '' },
  };
  const ctx: Record<string, unknown> = {
    fs: () => ({
      exists: () => Promise.resolve(false),
      readText: (p: string) =>
        Promise.resolve(
          p.endsWith('设置.json') ? JSON.stringify({ script: SCRIPT }) : JSON.stringify(registry),
        ),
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
      if (event === 'session-cleanup/state') states.push(payload);
    },
    effect(cb: () => (() => void) | void) {
      const stop = cb();
      const disposer = typeof stop === 'function' ? stop : () => undefined;
      disposers.push(disposer);
      return disposer;
    },
    'member-feng:service': {
      deleteSessions: (items: unknown[]) => {
        deleted.push(items);
        return Promise.resolve(
          items.map((item) => ({
            id: (item as { sessionId: string }).sessionId,
            ok: true,
            error: '',
          })),
        );
      },
    },
  };
  const executor = (program: string, args: readonly string[], options: { timeoutMs: number }) => {
    calls.push({ program, args: [...args], options: { ...options } });
    let stdout = '';
    if (args.includes('--plan')) {
      for (const id of args) {
        if (id.startsWith('--')) continue;
        stdout +=
          (id === 's-gone' ? planLine(id) : keepLine(id, '最近 15 分钟有改动，还在跑')) + '\n';
      }
    }
    return Promise.resolve({ stdout, stderr: '', exitCode: 0, timedOut: false });
  };
  applySessionCleanup(ctx, { dataDir: DATA_DIR }, { executor });
  return {
    calls,
    states,
    disposers,
    deleted,
    async dispatch(payload: Record<string, unknown>) {
      await Promise.all(
        [...(listeners.get(GROUP_DELETED_EVENT) ?? [])].map((listener) => listener(payload)),
      );
    },
  };
}

describe('群会话彻底删掉后清帮手会话', () => {
  it('只对这个群派出去的两条走 cleanSome 真删：在跑的留下、能删的经成员删并从清单划掉，别的条目不碰', async () => {
    const h = makeHarness();
    await h.dispatch({
      type: GROUP_DELETED_EVENT,
      pluginId: 'groups',
      sessionId: 'G-1',
      memberIds: [],
    });

    expect(h.calls.map((c) => c.args)).toEqual([
      [SCRIPT, 's-run', 's-gone', '--json', '--plan'],
      [SCRIPT, '--forget', 's-gone'],
    ]);
    expect(
      h.calls.every((c) => c.program === execPath && c.options.timeoutMs === CLEANUP_TIMEOUT_MS),
    ).toBe(true);
    expect(h.deleted).toEqual([[{ sessionId: 's-gone' }]]);
    const state = h.states.at(-1);
    expect(state).toMatchObject({
      op: 'cleanSome',
      ok: true,
      confirmed: true,
      deleted: [{ id: 's-gone' }],
    });
    expect(
      (state?.['sessions'] as Record<string, unknown>[]).find((row) => row['id'] === 's-run'),
    ).toMatchObject({ action: 'skip', reason: '最近 15 分钟有改动，还在跑' });
    expect(JSON.stringify(h.calls)).not.toContain('s-other');
    expect(JSON.stringify(h.calls)).not.toContain('s-old');
    expect(JSON.stringify(h.deleted)).not.toContain('s-other');
    expect(JSON.stringify(h.deleted)).not.toContain('s-old');

    // 插件关掉退订：卸载后再发事件不会再跑脚本、不会调成员。
    for (const dispose of h.disposers) dispose();
    await h.dispatch({
      type: GROUP_DELETED_EVENT,
      pluginId: 'groups',
      sessionId: 'G-1',
      memberIds: [],
    });
    expect(h.calls).toHaveLength(2);
    expect(h.deleted).toHaveLength(1);
  });

  it('清单里没有这个群的条目时一行脚本都不跑', async () => {
    const h = makeHarness();
    await h.dispatch({
      type: GROUP_DELETED_EVENT,
      pluginId: 'groups',
      sessionId: 'G-没有派活',
      memberIds: [],
    });
    expect(h.calls).toEqual([]);
    expect(h.deleted).toEqual([]);
  });

  it('坏事件不触发清理', async () => {
    const h = makeHarness();
    await h.dispatch({ type: GROUP_DELETED_EVENT, pluginId: 'groups', sessionId: '' });
    expect(h.calls).toEqual([]);
    expect(h.deleted).toEqual([]);
  });
});

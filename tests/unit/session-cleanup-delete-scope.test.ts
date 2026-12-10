// 覆盖：plugins/session-cleanup/server 的汇总口径
// 真删的才算「清掉了」，本来就不在的单列原因；按一家「全部删除」只把这一家的编号交给成员服务。
import { afterEach, describe, expect, it, vi } from 'vitest';

const serverUrl = new URL('../../plugins/session-cleanup/server/index.mjs', import.meta.url).href;
const { handleSessionCleanupCommand } = (await import(serverUrl)) as {
  handleSessionCleanupCommand: (
    ctx: unknown,
    resources: unknown,
    payload: unknown,
    deps: unknown,
  ) => Promise<Record<string, unknown>>;
};

interface Row {
  id: string;
  cli: string;
  action: string;
}

const SCRIPT = '假清理脚本.cjs';
const savedScript = process.env['PAI_CLEAN_SCRIPT'];
afterEach(() => {
  if (savedScript === undefined) delete process.env['PAI_CLEAN_SCRIPT'];
  else process.env['PAI_CLEAN_SCRIPT'] = savedScript;
});

function ctxWith(
  services: Record<string, (items: unknown[]) => Promise<unknown[]>>,
  emit: (event: unknown, state: Record<string, unknown>) => void = () => undefined,
) {
  const ctx: Record<string, unknown> = {
    emit,
    on: () => () => undefined,
    effect: () => undefined,
    fs: () => ({ readText: () => Promise.resolve('{}'), exists: () => Promise.resolve(true) }),
    reflect: { get: () => null },
  };
  for (const [name, del] of Object.entries(services)) ctx[name] = { deleteSessions: del };
  return ctx;
}

function executorFor(rows: readonly Row[]) {
  return (_program: unknown, argv: unknown[]) => {
    const ids = argv.filter(
      (a) => typeof a === 'string' && !String(a).startsWith('--') && a !== SCRIPT,
    );
    const picked = rows.filter((row) => ids.includes(row.id));
    return Promise.resolve({
      stdout: picked.map((row) => JSON.stringify(row)).join('\n') + (picked.length ? '\n' : ''),
      exitCode: 0,
    });
  };
}

function run(
  rows: readonly Row[],
  services: Record<string, (items: unknown[]) => Promise<unknown[]>>,
  ids: string[],
  emit?: (event: unknown, state: Record<string, unknown>) => void,
) {
  process.env['PAI_CLEAN_SCRIPT'] = SCRIPT;
  return handleSessionCleanupCommand(
    ctxWith(services, emit),
    { dataDir: '/假数据目录', pluginDir: '/假插件目录' },
    { op: 'cleanSome', sessionIds: ids, confirm: true },
    { executor: executorFor(rows), program: 'node' },
  );
}

const fengRow: Row = { id: 'f1', cli: '风', action: 'delete' };
const fengRow2: Row = { id: 'f2', cli: '风', action: 'delete' };
const marvisRow: Row = { id: 'm1', cli: 'marvis', action: 'delete' };

describe('会话清理汇总：只把真删的算清掉了', () => {
  it('成员标了 missing：不进 deleted，在 sessions 里单列「本来就不在」', async () => {
    const state = await run(
      [fengRow],
      {
        'member-feng:service': () =>
          Promise.resolve([{ id: 'f1', ok: true, error: '', missing: true }]),
      },
      ['f1'],
    );
    expect(state['deleted']).toEqual([]);
    expect((state['missing'] as Row[]).map((row) => row.id)).toEqual(['f1']);
    const session = (state['sessions'] as Record<string, unknown>[]).find(
      (row) => row['id'] === 'f1',
    );
    expect(session?.['action']).toBe('skip');
    expect(session?.['reason']).toBe('本来就不在');
    expect(state['message']).toBe('已清理 0 个会话；本来就不在 1 条');
    const emit = vi.fn();
    await run(
      [fengRow],
      {
        'member-feng:service': () =>
          Promise.resolve([{ id: 'f1', ok: true, error: '', missing: true }]),
      },
      ['f1'],
      emit,
    );
    expect(emit).toHaveBeenCalledWith(
      'session-cleanup/state',
      expect.objectContaining({
        ok: true,
        message: '已清理 0 个会话；本来就不在 1 条',
        deleted: [],
        missing: [expect.objectContaining({ id: 'f1' })],
      }),
    );
  });

  it('真删的和 missing 混在一起：deleted 只留真删的，missing 按原因单列', async () => {
    const state = await run(
      [fengRow, fengRow2],
      {
        'member-feng:service': (items) =>
          Promise.resolve(
            items.map((item) => {
              const id = (item as { sessionId: string }).sessionId;
              return id === 'f2'
                ? { id, ok: true, error: '', missing: true }
                : { id, ok: true, error: '' };
            }),
          ),
      },
      ['f1', 'f2'],
    );
    expect((state['deleted'] as Row[]).map((row) => row.id)).toEqual(['f1']);
    expect((state['missing'] as Row[]).map((row) => row.id)).toEqual(['f2']);
    const sessions = state['sessions'] as Record<string, unknown>[];
    expect(sessions.find((row) => row['id'] === 'f1')?.['action']).toBe('delete');
    expect(sessions.find((row) => row['id'] === 'f2')?.['reason']).toBe('本来就不在');
  });

  it('没删成的按成员给的原因单列，不混进 deleted', async () => {
    const state = await run(
      [fengRow],
      {
        'member-feng:service': () =>
          Promise.resolve([{ id: 'f1', ok: false, error: '文件被占用' }]),
      },
      ['f1'],
    );
    expect(state['deleted']).toEqual([]);
    expect(state['missing']).toEqual([]);
    const session = (state['sessions'] as Record<string, unknown>[]).find(
      (row) => row['id'] === 'f1',
    );
    expect(session?.['action']).toBe('skip');
    expect(session?.['reason']).toBe('文件被占用');
  });
});

describe('会话清理：按一家全部删除只删这一家', () => {
  it('cleanSome 只带这一家的编号，另一家的会话不动', async () => {
    const marvisCalls: unknown[][] = [];
    const state = await run(
      [fengRow, marvisRow],
      {
        'member-feng:service': () => Promise.resolve([{ id: 'f1', ok: true, error: '' }]),
        'member-marvis:service': (items) => {
          marvisCalls.push(items);
          return Promise.resolve([]);
        },
      },
      ['f1'],
    );
    expect((state['deleted'] as Row[]).map((row) => row.id)).toEqual(['f1']);
    expect((state['sessions'] as Row[]).map((row) => row.id)).toEqual(['f1']);
    expect(marvisCalls).toEqual([]);
  });
});

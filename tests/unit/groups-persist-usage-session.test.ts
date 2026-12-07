import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createGroupsStore, openStore, type Store } from '../../packages/store/src/index';

/**
 * 用量按「日期|成员|对话」落盘：重启后同一成员同一天在两段对话里的用量都还在，不再只剩一份；
 * 库里旧格式（编号「日期|成员」、内容不带对话号）读回不丢，下一次落盘换成新编号、旧那条删掉。
 */
const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const dirs: string[] = [];
const opened: Store[] = [];
afterEach(() => {
  for (const store of opened.splice(0)) {
    store.close();
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'groups-persist-usage-'));
  dirs.push(dir);
  return join(dir, 'settings.db');
}

interface UsageRow {
  readonly day: string;
  readonly memberId: string;
  readonly sessionId?: string;
  readonly used: number | null;
  readonly size: number | null;
}

interface UsageView {
  readonly byMember: Record<string, { used: number | null }>;
  readonly bySession: Record<string, Record<string, { used: number | null; day: string }>>;
  readonly byDay: UsageRow[];
}

/** 起一个群服务：假上下文带着真的 groups:store 服务，按编号各存一份别的状态。 */
async function startGroups(path: string) {
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => unknown>>();
  const sent: { event: string; payload: Record<string, unknown> }[] = [];
  const store = openStore(path, migrationsDir);
  opened.push(store);
  const ctx = {
    'groups:store': createGroupsStore(store),
    on(event: string, listener: (payload: Record<string, unknown>) => unknown) {
      const set = listeners.get(event) ?? new Set<(payload: Record<string, unknown>) => unknown>();
      set.add(listener);
      listeners.set(event, set);
      return () => {
        set.delete(listener);
      };
    },
    emit(event: string, payload: Record<string, unknown>) {
      sent.push({ event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) {
        void listener(payload);
      }
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  const plugin = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
    default: (context: unknown, resources: Record<string, unknown>) => Promise<unknown>;
  };
  await plugin.default(ctx, {});
  const emit = (event: string, payload: Record<string, unknown>) => {
    for (const listener of [...(listeners.get(event) ?? [])]) {
      void listener(payload);
    }
  };
  return {
    command(payload: Record<string, unknown>): void {
      emit('groups/command', payload);
    },
    emit(event: string, payload: Record<string, unknown>): void {
      emit(event, payload);
    },
    usage(): UsageView {
      const state = sent.filter((entry) => entry.event === 'groups/state').at(-1)?.payload['state'];
      return (state as { usage: UsageView }).usage;
    },
  };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function report(memberId: string, sessionId: string, used: number): Record<string, unknown> {
  return {
    type: 'usage/updated',
    memberId,
    sessionId,
    day: '2026-12-08',
    used,
    size: 1000,
    cost: 0.1,
    currency: 'USD',
  };
}

/** 库里 usage 这一类现在有哪些编号、各自的内容。 */
function usageRowsOf(path: string): Map<string, Record<string, unknown>> {
  const store = openStore(path, migrationsDir);
  try {
    const rows = new Map<string, Record<string, unknown>>();
    for (const extra of createGroupsStore(store).load().extras) {
      if (extra.kind !== 'usage') continue;
      rows.set(extra.id, extra.payload as Record<string, unknown>);
    }
    return rows;
  } finally {
    store.close();
  }
}

/** 另一件活正在改的件（内存、模型服务等）也不由这里动，这里只管群用量落盘。 */
describe('群用量按对话落盘', () => {
  it('同一成员同一天在两段对话各记一次：重启后两行都在，数各自对', async () => {
    const path = tempDb();
    const first = await startGroups(path);
    first.command({
      op: 'createGroup',
      id: 'g-usage',
      name: '用量群',
      members: [{ id: 'fake-a', label: '假甲' }],
    });
    first.emit('usage/updated', report('fake-a', 's-1', 100));
    first.emit('usage/updated', report('fake-a', 's-2', 200));
    await settle();
    expect(usageRowsOf(path).size).toBe(2);

    const second = await startGroups(path);
    const usage = second.usage();
    expect(usage.bySession['fake-a']).toMatchObject({
      's-1': { used: 100, day: '2026-12-08' },
      's-2': { used: 200, day: '2026-12-08' },
    });
    expect(usage.byDay.map((row) => [row.sessionId, row.used]).sort()).toEqual([
      ['s-1', 100],
      ['s-2', 200],
    ]);
  });

  it('库里旧格式用量（编号「日期|成员」、内容不带对话号）读回补成空对话，下一次落盘换新编号、旧那条删掉', async () => {
    const path = tempDb();
    const first = await startGroups(path);
    first.command({
      op: 'createGroup',
      id: 'g-old',
      name: '旧格式群',
      members: [{ id: 'fake-a', label: '假甲' }],
    });
    await settle();
    // 造一条旧版本写下的用量：编号只有日期和成员，内容里没有 sessionId。
    const seed = openStore(path, migrationsDir);
    try {
      createGroupsStore(seed).putExtra('usage', '2026-12-08|fake-a', {
        day: '2026-12-08',
        memberId: 'fake-a',
        used: 300,
        size: 1000,
        cost: null,
        currency: '',
        estimated: false,
        tokenReported: true,
        at: 1,
      });
    } finally {
      seed.close();
    }
    expect([...usageRowsOf(path).keys()]).toEqual(['2026-12-08|fake-a']);

    const second = await startGroups(path);
    // 读回不丢，对话号补成空串，数还是那条。
    expect(second.usage().byDay).toMatchObject([
      { day: '2026-12-08', memberId: 'fake-a', sessionId: '', used: 300 },
    ]);

    // 恢复时那次同步就把旧编号换成新编号：旧那条写 null 删掉。
    const rows = usageRowsOf(path);
    expect([...rows.keys()]).toEqual(['2026-12-08|fake-a|']);
    expect(rows.get('2026-12-08|fake-a|')).toMatchObject({
      day: '2026-12-08',
      memberId: 'fake-a',
      used: 300,
    });

    // 再重启一次读回的还是那条，不会变成两份。
    const third = await startGroups(path);
    expect(third.usage().byDay).toMatchObject([
      { day: '2026-12-08', memberId: 'fake-a', sessionId: '', used: 300 },
    ]);
  });

  it('读回后再在同一对话记一次：换成新数，不多出一行', async () => {
    const path = tempDb();
    const first = await startGroups(path);
    first.command({
      op: 'createGroup',
      id: 'g-again',
      name: '再记群',
      members: [{ id: 'fake-a', label: '假甲' }],
    });
    first.emit('usage/updated', report('fake-a', 's-1', 100));
    first.emit('usage/updated', report('fake-a', 's-2', 200));
    await settle();

    const second = await startGroups(path);
    second.emit('usage/updated', report('fake-a', 's-1', 150));
    await settle();
    const usage = second.usage();
    expect(usage.byDay.map((row) => [row.sessionId, row.used]).sort()).toEqual([
      ['s-1', 150],
      ['s-2', 200],
    ]);
    expect(usageRowsOf(path).size).toBe(2);

    const third = await startGroups(path);
    expect(
      third
        .usage()
        .byDay.map((row) => [row.sessionId, row.used])
        .sort(),
    ).toEqual([
      ['s-1', 150],
      ['s-2', 200],
    ]);
  });
});

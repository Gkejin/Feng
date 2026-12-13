import { describe, expect, it } from 'vitest';

import { createScheduleTable } from '../../plugins/schedule/schedules.mjs';

const timezone = 'Asia/Shanghai';
const t0 = new Date('2026-11-19T00:00:00.000Z');

function task(overrides: Record<string, unknown> = {}) {
  return {
    cron: '*/1 * * * *',
    timezone,
    text: '检查队列',
    memberId: 'member-1',
    sessionMode: 'new' as const,
    catchUp: 'skip' as const,
    ...overrides,
  };
}

describe('调度条目 resultSessionId（结果回送目标会话）', () => {
  it('带合法 resultSessionId 的条目建表、add、toJSON 存档再重建都保留原值', () => {
    const original = createScheduleTable({ now: t0 });
    const added = original.add(task({ id: 'targeted', resultSessionId: 'session-42' }), t0);
    expect(added.resultSessionId).toBe('session-42');

    const saved = JSON.parse(JSON.stringify(original.toJSON())) as unknown[];
    const restored = createScheduleTable({ now: t0, initial: saved });
    expect(restored.skipped).toEqual([]);
    expect(restored.toJSON()[0]?.resultSessionId).toBe('session-42');
  });

  it('老条目没有 resultSessionId 时照常读，统一补成 null', () => {
    const legacy = { ...task(), id: 'legacy', createdAt: t0.toISOString() };
    const table = createScheduleTable({ now: t0, initial: [legacy] });
    expect(table.skipped).toEqual([]);
    expect(table.toJSON()[0]?.resultSessionId).toBe(null);
    expect(table.list()[0]?.nextRun).toBe(new Date('2026-11-19T00:01:00.000Z').toISOString());
  });

  it('resultSessionId 为 null 或 undefined 表示不回送，都存成 null', () => {
    const table = createScheduleTable({ now: t0 });
    expect(table.add(task({ resultSessionId: null }), t0).resultSessionId).toBe(null);
    expect(table.add(task({ resultSessionId: undefined }), t0).resultSessionId).toBe(null);
  });

  it('resultSessionId 格式错误时 add 拒绝、initial 里坏条目被跳过并记原因', () => {
    const table = createScheduleTable({ now: t0 });
    for (const bad of ['', '   ', 123, {}, true]) {
      expect(() => table.add(task({ resultSessionId: bad }), t0)).toThrowError(
        /resultSessionId 必须是非空字符串/,
      );
    }
    const loaded = createScheduleTable({
      now: t0,
      initial: [
        { ...task({ resultSessionId: '   ' }), id: 'bad-target', createdAt: t0.toISOString() },
      ],
    });
    expect(loaded.skipped).toEqual([
      { id: 'bad-target', reason: 'resultSessionId 必须是非空字符串' },
    ]);
    expect(loaded.toJSON()).toEqual([]);
  });
});

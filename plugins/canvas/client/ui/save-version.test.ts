import { describe, expect, it } from 'vitest';
import { CONFLICT_TEXT, replyOf } from './api';
import { listedVersionOf, replyVersionOf, saveFieldsOf, versionOf } from './save-version';

describe('画布存盘版本基线', () => {
  it('updatedAt 数字和 ISO 时间都换成毫秒，认不出的给 null', () => {
    expect(versionOf(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(versionOf('2026-12-09T10:00:00.000Z')).toBe(Date.parse('2026-12-09T10:00:00.000Z'));
    expect(versionOf('不是时间')).toBeNull();
    expect(versionOf(0)).toBeNull();
    expect(versionOf(undefined)).toBeNull();
  });

  it('存盘成功的回执里取新画布的 updatedAt 当新基线', () => {
    expect(replyVersionOf({ canvas: { updatedAt: '2026-12-09T10:00:01.000Z' } })).toBe(
      Date.parse('2026-12-09T10:00:01.000Z'),
    );
    expect(replyVersionOf({ canvas: null })).toBeNull();
    expect(replyVersionOf({})).toBeNull();
  });

  it('打开画布时从清单里取这张的 updatedAt，清单里没有给 null', () => {
    const list = [
      { name: '草图', updatedAt: 111 },
      { name: '方案', updatedAt: 0 },
    ];
    expect(listedVersionOf(list, '草图')).toBe(111);
    expect(listedVersionOf(list, '方案')).toBeNull();
    expect(listedVersionOf(list, '别的')).toBeNull();
  });

  it('基线已知才带 baseUpdatedAt', () => {
    const canvas = { nodes: [], edges: [] };
    expect(saveFieldsOf('草图', canvas, 111)).toEqual({
      name: '草图',
      canvas,
      baseUpdatedAt: 111,
    });
    expect(saveFieldsOf('草图', canvas, null)).toEqual({ name: '草图', canvas });
  });

  it('后端回冲突时认成冲突，带上磁盘上最新的画布', () => {
    const latest = { nodes: [], edges: [] };
    const reply = replyOf(
      { state: { requestId: 'r1', ok: false, conflict: true, canvas: latest } },
      'r1',
    );
    expect(reply).toEqual({
      ok: false,
      error: CONFLICT_TEXT,
      conflict: { fields: { requestId: 'r1', ok: false, conflict: true, canvas: latest } },
    });
  });

  it('普通失败不当成冲突', () => {
    const reply = replyOf({ state: { requestId: 'r2', ok: false, error: 'timeout' } }, 'r2');
    expect(reply?.ok).toBe(false);
    expect(reply !== null && !reply.ok && reply.conflict === undefined).toBe(true);
  });
});

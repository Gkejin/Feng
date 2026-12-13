import { describe, expect, it } from 'vitest';
import { type TimelineItem } from '@host';
import { isNoticeRole, noticeAction } from './notice';

function item(role: string, detail: Record<string, unknown>): TimelineItem {
  return {
    id: 'n1',
    sessionId: 's-1',
    memberId: 'codex',
    role,
    text: '',
    at: 1,
    seq: 1,
    round: 1,
    updatedAt: 1,
    streaming: false,
    detail,
  };
}

describe('时间线提示行', () => {
  it('哪些行算提示行：设置变动、压缩、挡活和成员出错', () => {
    for (const role of ['config', 'compaction', 'concurrency', 'member_error']) {
      expect(isNoticeRole(role)).toBe(true);
    }
    expect(isNoticeRole('message')).toBe(false);
    expect(isNoticeRole('tool_call')).toBe(false);
  });

  it('成员出错且带了设置位置：给「去设置 > 模型服务」，直达那一节', () => {
    expect(
      noticeAction(item('member_error', { memberId: 'codex', settingTarget: 'models.services' })),
    ).toEqual({ kind: 'settings', label: '去设置 > 模型服务', targetId: 'models.services' });
  });

  it('成员出错带额度标记：给「看用量」，不再给去设置', () => {
    expect(
      noticeAction(
        item('member_error', { memberId: 'codex', quota: true, settingTarget: 'models.services' }),
      ),
    ).toEqual({ kind: 'usage', label: '看用量' });
    // 额度标记不是 true 的照旧走设置位置。
    expect(
      noticeAction(
        item('member_error', { memberId: 'codex', quota: false, settingTarget: 'models.services' }),
      ),
    ).toEqual({ kind: 'settings', label: '去设置 > 模型服务', targetId: 'models.services' });
    expect(noticeAction(item('member_error', { memberId: 'codex', quota: 'true' }))).toBeNull();
  });

  it('成员出错没带设置位置：只说原因，不给按钮', () => {
    expect(noticeAction(item('member_error', { memberId: 'codex' }))).toBeNull();
    expect(noticeAction(item('member_error', { memberId: 'codex', settingTarget: '' }))).toBeNull();
  });

  it('挡活提示照旧：并发满了去改上限，在休息去改休息时段', () => {
    expect(noticeAction(item('concurrency', { memberId: 'codex' }))).toEqual({
      kind: 'settings',
      label: '去改同时最多干几件',
      targetId: 'dispatch.codex.limit',
    });
    expect(noticeAction(item('concurrency', { memberId: 'codex', kind: 'rest' }))).toEqual({
      kind: 'settings',
      label: '去改休息时间',
      targetId: 'dispatch.codex.rest',
    });
    expect(noticeAction(item('concurrency', {}))).toBeNull();
    expect(noticeAction(item('config', { settingTarget: 'models.services' }))).toBeNull();
  });
});

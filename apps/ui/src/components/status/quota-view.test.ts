import { describe, expect, it } from 'vitest';
import {
  exhaustedCount,
  quotaLevel,
  quotaMembers,
  remainingText,
  resetText,
  sourceText,
  usageTriggerLabel,
  visibleAccounts,
  type QuotaRow,
  type QuotaWindow,
} from './quota-view';

const NOW = new Date(2026, 11, 7, 10, 0).getTime();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function slot(patch: Partial<QuotaWindow> = {}): QuotaWindow {
  return {
    resetAt: NOW + 2 * HOUR + 13 * MINUTE,
    source: 'auto_status',
    observedAt: NOW - 3 * MINUTE,
    remainingPercent: 40,
    exhausted: false,
    ...patch,
  };
}

function row(patch: Partial<QuotaRow> = {}): QuotaRow {
  return {
    memberId: 'claude',
    account: '7f3a9c2e41b0aa',
    display: null,
    current: false,
    suspectSwitched: false,
    ...patch,
  };
}

describe('订阅额度：每档四种状态', () => {
  it('正常：剩余大于 20% 写「剩 40%」', () => {
    expect(quotaLevel(slot(), NOW)).toBe('ok');
    expect(remainingText(slot(), NOW)).toBe('剩 40%');
  });

  it('快用完：剩余不超过 20%', () => {
    const low = slot({ remainingPercent: 12.5 });
    expect(quotaLevel(low, NOW)).toBe('low');
    expect(remainingText(low, NOW)).toBe('剩 12%');
  });

  it('用完：剩 0，或标了用完且还没到重置', () => {
    expect(quotaLevel(slot({ remainingPercent: 0 }), NOW)).toBe('out');
    const flagged = slot({ remainingPercent: null, exhausted: true });
    expect(quotaLevel(flagged, NOW)).toBe('out');
    expect(remainingText(flagged, NOW)).toBe('用完');
    // 过了重置时刻就不再算用完。
    expect(quotaLevel(slot({ exhausted: true, resetAt: NOW - MINUTE }), NOW)).toBe('ok');
  });

  it('未知：后端没给剩余写「未知」，不算快用完也不算用完', () => {
    const unknown = slot({ remainingPercent: null });
    expect(quotaLevel(unknown, NOW)).toBe('unknown');
    expect(remainingText(unknown, NOW)).toBe('未知');
    expect(exhaustedCount([row({ weekly: unknown })], NOW)).toBe(0);
  });
});

describe('订阅额度：重置和来源的写法', () => {
  it('一小时内、一天内、更远、已到点各一种', () => {
    expect(resetText(NOW + 47 * MINUTE, NOW)).toBe('47 分后重置');
    expect(resetText(NOW + 2 * HOUR + 13 * MINUTE, NOW)).toBe('2 小时 13 分后重置');
    expect(resetText(new Date(2026, 11, 11, 17, 31).getTime(), NOW)).toBe('12 月 11 日 17:31 重置');
    expect(resetText(NOW - MINUTE, NOW)).toBe('应已重置，等确认');
    expect(resetText(undefined, NOW)).toBe('重置时刻未知');
  });

  it('来源取两档里最近看到的那档', () => {
    const value = row({
      five_hour: slot({ source: 'auto_error', observedAt: NOW - 30 * MINUTE }),
      weekly: slot({ source: 'manual', observedAt: NOW - 3 * MINUTE }),
    });
    expect(sourceText(value, NOW)).toBe('手填 · 3 分钟前看到');
  });
});

describe('订阅额度：一人多号', () => {
  it('在用的排第一，其余照后端顺序，剩余多少不改位置', () => {
    const rows = [
      row({ account: 'a', five_hour: slot({ remainingPercent: 90 }) }),
      row({ account: 'b', five_hour: slot({ remainingPercent: 5 }) }),
      row({ account: 'c', current: true, five_hour: slot({ remainingPercent: 50 }) }),
      row({ memberId: 'antigravity-claude', account: 'x' }),
    ];
    const members = quotaMembers(rows, NOW);
    expect(members.map((member) => member.memberId)).toEqual(['claude', 'antigravity-claude']);
    expect(members[0]?.accounts.map((item) => item.account)).toEqual(['c', 'a', 'b']);
    const later = quotaMembers(
      rows.map((item) =>
        item.account === 'a' ? { ...item, five_hour: slot({ remainingPercent: 1 }) } : item,
      ),
      NOW,
    );
    expect(later[0]?.accounts.map((item) => item.account)).toEqual(['c', 'a', 'b']);
  });

  it('超过 4 个号时不在用的收成一行，点开全露', () => {
    const accounts = ['a', 'b', 'c', 'd', 'e'].map((account) =>
      row({ account, current: account === 'c' }),
    );
    expect(visibleAccounts(accounts, false)).toEqual({ shown: [accounts[2]], folded: 4 });
    expect(visibleAccounts(accounts, true)).toEqual({ shown: accounts, folded: 0 });
    expect(visibleAccounts(accounts.slice(0, 4), false).folded).toBe(0);
  });
});

describe('订阅额度：「用量」按钮', () => {
  it('有号用完时读屏念「用量，有 N 个号额度用完」，没有就只念「用量」', () => {
    const rows = [
      row({ account: 'a', five_hour: slot({ remainingPercent: 0 }) }),
      row({ account: 'b', weekly: slot({ exhausted: true }) }),
      row({ account: 'c', weekly: slot() }),
    ];
    const count = exhaustedCount(rows, NOW);
    expect(count).toBe(2);
    expect(usageTriggerLabel(count)).toBe('用量，有 2 个号额度用完');
    expect(usageTriggerLabel(0)).toBe('用量');
  });
});

/**
 * 订阅额度卡片的纯计算：每档是正常、快用完、用完还是未知，剩余、重置、来源各写成什么字，
 * 一个成员的几个号怎么排、几个号额度用完。规格见参考包「额度卡片」。
 */
import type { ActivityState } from '../../host/kit/activity-store';

/** 按账号的一行额度，形状跟活动仓库里那份一样。 */
export type QuotaRow = ActivityState['quotaRows'][number];
/** 一档（5 小时或每周）的额度。 */
export type QuotaWindow = NonNullable<QuotaRow['five_hour']>;

/** 两档的先后：5 小时在上、每周在下。 */
export const QUOTA_WINDOWS = [
  { key: 'five_hour', label: '5 小时' },
  { key: 'weekly', label: '每周' },
] as const;

/** 剩余不超过这个百分比算快用完。 */
export const LOW_PERCENT = 20;
/** 一个成员超过这么多个号时，不在用的收成一行。 */
export const FOLD_ACCOUNTS = 4;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 颜色只表一件事：正常、快用完、用完、未知四样，这一档没数据是 none。 */
export type QuotaLevel = 'ok' | 'low' | 'out' | 'unknown' | 'none';

/** 一档算哪种：剩 0 或标了用完且没到重置是用完；没给剩余是未知；剩余不超过 20% 是快用完。 */
export function quotaLevel(slot: QuotaWindow | undefined, now: number): QuotaLevel {
  if (slot === undefined) return 'none';
  if (slot.remainingPercent === 0 || (slot.exhausted && slot.resetAt > now)) return 'out';
  if (slot.remainingPercent === null) return 'unknown';
  return slot.remainingPercent <= LOW_PERCENT ? 'low' : 'ok';
}

/** 剩余整数百分比：有余量却不到 1% 也写 1，免得「剩 0%」却不算用完。 */
export function remainingPercent(slot: QuotaWindow): number {
  const value = slot.remainingPercent ?? 0;
  if (value <= 0) return 0;
  return Math.min(100, Math.max(1, Math.floor(value)));
}

/** 剩余列的字：「剩 40%」「用完」「未知」。 */
export function remainingText(slot: QuotaWindow | undefined, now: number): string {
  const level = quotaLevel(slot, now);
  if (slot === undefined || level === 'none') return '';
  if (level === 'out') return '用完';
  if (level === 'unknown') return '未知';
  return `剩 ${remainingPercent(slot)}%`;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 重置：1 小时内写「47 分后重置」，24 小时内写「2 小时 13 分后重置」，再远写「12 月 11 日 17:31 重置」。 */
export function resetText(resetAt: number | undefined, now: number): string {
  if (resetAt === undefined || !Number.isFinite(resetAt) || resetAt <= 0) return '重置时刻未知';
  const left = resetAt - now;
  if (left <= 0) return '应已重置，等确认';
  if (left < HOUR) return `${Math.max(1, Math.ceil(left / MINUTE))} 分后重置`;
  if (left < DAY) {
    const hours = Math.floor(left / HOUR);
    const minutes = Math.floor((left % HOUR) / MINUTE);
    return minutes === 0 ? `${hours} 小时后重置` : `${hours} 小时 ${minutes} 分后重置`;
  }
  const at = new Date(resetAt);
  return `${at.getMonth() + 1} 月 ${at.getDate()} 日 ${pad(at.getHours())}:${pad(at.getMinutes())} 重置`;
}

const SOURCE_TEXT: Readonly<Record<QuotaWindow['source'], string>> = {
  auto_error: '报错带回',
  auto_status: '主动查到',
  manual: '手填',
};

function agoText(observedAt: number, now: number): string {
  const ago = now - observedAt;
  if (observedAt <= 0) return '';
  if (ago < MINUTE) return '刚刚看到';
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)} 分钟前看到`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)} 小时前看到`;
  const at = new Date(observedAt);
  return `${at.getMonth() + 1} 月 ${at.getDate()} 日看到`;
}

/** 来源小字：取两档里最近看到的那一档，「报错带回 · 3 分钟前看到」。 */
export function sourceText(row: QuotaRow, now: number): string {
  const windows = [row.five_hour, row.weekly].filter(
    (slot): slot is QuotaWindow => slot !== undefined,
  );
  const latest = windows.sort((left, right) => right.observedAt - left.observedAt)[0];
  if (latest === undefined) return '';
  const ago = agoText(latest.observedAt, now);
  return ago === '' ? SOURCE_TEXT[latest.source] : `${SOURCE_TEXT[latest.source]} · ${ago}`;
}

/** 账号怎么称呼：打码邮箱优先，认不出写账号前 12 位。 */
export function accountText(row: QuotaRow): string {
  return row.display !== null && row.display !== '' ? row.display : row.account.slice(0, 12);
}

/** 这个号有没有哪一档用完了。 */
export function rowExhausted(row: QuotaRow, now: number): boolean {
  return quotaLevel(row.five_hour, now) === 'out' || quotaLevel(row.weekly, now) === 'out';
}

/** 一张卡：一个成员和他的几个号。 */
export interface QuotaMember {
  readonly memberId: string;
  /** 在用的排第一，其余按后端给的顺序，不随剩余多少跳。 */
  readonly accounts: readonly QuotaRow[];
  readonly exhausted: boolean;
}

/** 按成员归拢：成员按第一次出现的先后，号里在用的排第一，其余照原顺序。 */
export function quotaMembers(rows: readonly QuotaRow[], now: number): readonly QuotaMember[] {
  const order: string[] = [];
  const byMember = new Map<string, QuotaRow[]>();
  for (const row of rows) {
    const list = byMember.get(row.memberId);
    if (list === undefined) {
      order.push(row.memberId);
      byMember.set(row.memberId, [row]);
    } else {
      list.push(row);
    }
  }
  return order.map((memberId) => {
    const list = byMember.get(memberId) ?? [];
    const accounts = [...list.filter((row) => row.current), ...list.filter((row) => !row.current)];
    return { memberId, accounts, exhausted: accounts.some((row) => rowExhausted(row, now)) };
  });
}

/** 超过 4 个号时只露在用的，其余收成「还有 N 个号」；没收就是 0。 */
export function visibleAccounts(
  accounts: readonly QuotaRow[],
  expanded: boolean,
): { readonly shown: readonly QuotaRow[]; readonly folded: number } {
  if (expanded || accounts.length <= FOLD_ACCOUNTS) return { shown: accounts, folded: 0 };
  const shown = accounts.filter((row) => row.current);
  return { shown, folded: accounts.length - shown.length };
}

/** 额度用完的号有几个：「用量」按钮的圆点和读屏都看它。 */
export function exhaustedCount(rows: readonly QuotaRow[], now: number): number {
  return rows.filter((row) => rowExhausted(row, now)).length;
}

/** 「用量」按钮给读屏念的名字。 */
export function usageTriggerLabel(exhausted: number): string {
  return exhausted > 0 ? `用量，有 ${exhausted} 个号额度用完` : '用量';
}

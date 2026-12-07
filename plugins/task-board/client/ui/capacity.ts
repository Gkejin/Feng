/** 成员名额：派活给的上限、在跑几件、空着的原因，拼成进行中组头、组尾和没开动那句话。 */
import { asDict, count, list, resetText, text } from '@host';
import { padLatin } from './center-view';

/** 派活给的一位成员的名额：上限、在跑几件、空着的原因；没装派活插件时整份为空。 */
export interface MemberCapacity {
  readonly id: string;
  readonly limit: number;
  readonly running: number;
  /** quota 额度用完、rest 在休息、offDuty 没开、memory 内存不够；都不是为空串。 */
  readonly reason: string;
  /** 额度用完时派活带来的重置时刻（毫秒时间戳）；别的原因没有。 */
  readonly resetAt?: number;
}

/** offDuty 不在这里：没开的成员由成员名单的在岗标记写成「没开」。 */
const REASON_TEXT: Readonly<Record<string, string>> = {
  quota: '额度用完',
  rest: '在休息',
  memory: '内存不够',
};

export function parseCapacity(value: unknown): MemberCapacity[] {
  return list(value).flatMap((item) => {
    const record = asDict(item);
    const id = text(record['id']);
    if (id === '') return [];
    const reason = text(record['reason']);
    const resetAt = record['resetAt'];
    return [
      {
        id,
        limit: count(record['limit']),
        running: count(record['running']),
        reason,
        ...(reason === 'quota' && typeof resetAt === 'number' ? { resetAt } : {}),
      },
    ];
  });
}

/** 空着的原因和额度几点重置分开给：组尾要把名字夹在两截中间；不是额度用完、或没带重置时刻的 reset 为空串。 */
export function idleParts(
  capacity: MemberCapacity | undefined,
  now: number = Date.now(),
): { reason: string; reset: string } {
  if (capacity === undefined) return { reason: '', reset: '' };
  const reason = REASON_TEXT[capacity.reason] ?? '';
  const reset =
    capacity.reason === 'quota' && capacity.resetAt !== undefined
      ? resetText(capacity.resetAt, now)
      : '';
  return { reason, reset };
}

/**
 * 空着的成员为什么空：额度用完、在休息、内存不够；没原因为空串，算真空着。
 * 额度用完且知道几点重置时接上：「额度用完 · 2 小时 13 分后重置」。
 */
export function idleReason(capacity: MemberCapacity | undefined, now: number = Date.now()): string {
  const { reason, reset } = idleParts(capacity, now);
  return reason === '' || reset === '' ? reason : `${reason} · ${reset}`;
}

/** 组尾的一截：「额度用完：Antigravity · 12 月 11 日 17:31 重置」，没有重置时刻就只到名字。 */
export function heldText(reason: string, reset: string, names: string): string {
  return reset === '' ? `${reason}：${names}` : `${reason}：${names} · ${reset}`;
}

/**
 * 组头「在做 N」后面接的一截：占满写「已满」，额度、休息、内存卡着写原因，
 * 知道上限写「空 M」，不知道上限不接。
 */
export function laneRoom(
  capacity: MemberCapacity | undefined,
  doing: number,
  now: number = Date.now(),
): string {
  if (capacity === undefined || capacity.limit <= 0) return '';
  if (doing >= capacity.limit) return '已满';
  // 关掉的成员手上还有没做完的件：组头写「没开」，不写「空 M」让人以为还能派给它。
  if (capacity.reason === 'offDuty') return '没开';
  const why = idleReason(capacity, now);
  return why === '' ? `空 ${String(capacity.limit - doing)}` : why;
}

/** 读屏念的那截：组头的「空 2」念成「还能接 2 件」，别的照组头。 */
export function laneRoomSpoken(
  capacity: MemberCapacity | undefined,
  doing: number,
  now: number = Date.now(),
): string {
  const room = laneRoom(capacity, doing, now);
  if (capacity === undefined || !room.startsWith('空 ')) return room;
  return `还能接 ${String(capacity.limit - doing)} 件`;
}

/**
 * 进行中为 0 而排队有活时，按成员说破卡在哪：「Antigravity 额度用完、风在休息」；都没原因为空串。
 * 内存是整台电脑的事，不按成员一个个写，合成一句放在最前：「电脑内存不够，暂缓开新任务；Antigravity 额度用完」。
 */
export function blockedText(
  capacity: readonly MemberCapacity[],
  nameOf: (memberId: string) => string,
  now: number = Date.now(),
): string {
  const memory = capacity.some((item) => item.reason === 'memory');
  const members = capacity
    .flatMap((item) => {
      if (item.reason === 'memory') return [];
      const why = idleReason(item, now);
      return why === '' ? [] : [`${padLatin(nameOf(item.id), 'after')}${why}`];
    })
    .join('、');
  return [memory ? '电脑内存不够，暂缓开新任务' : '', members]
    .filter((part) => part !== '')
    .join('；');
}

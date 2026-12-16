import { definitionOf } from '@feng/contracts';
import { CONVERSATION_MEASURE_RATIO, MEASURE_PX_PER_CHAR, measureText } from './measure';

/**
 * 阅读一节的三个数字设置画成带单位的滑杆（走查 57、34）。
 * 存的仍是原来的设置键和原来的数（百分比、行距百分比、像素），旧值照读，只改怎么显示、怎么拖。
 */

/**
 * 界面缩放的字号阶梯：根字号按这几档放大，全软件的字号和间距都按 rem 跟着走。
 * 拖滑杆、按方向键只停在这几档上；旧设置里存的不在档上的数照样生效，显示成那个数。
 */
export const SCALE_LADDER: readonly number[] = [100, 110, 125, 150, 175, 200];

export type ReadingRangeKey = 'reading.fontSize' | 'reading.lineHeight' | 'reading.maxWidth';

interface RangeSpec {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  /** 只停在这几档上；没有就按 step 走。 */
  readonly ladder?: readonly number[];
  /** 滑杆右边显示的数，带单位。 */
  readonly show: (value: number) => string;
}

function bounds(key: ReadingRangeKey, fallbackMin: number, fallbackMax: number) {
  const definition = definitionOf(key);
  return {
    min: definition?.min ?? fallbackMin,
    max: definition?.max ?? fallbackMax,
    defaultValue: typeof definition?.defaultValue === 'number' ? definition.defaultValue : null,
  };
}

const SPECS: Readonly<Record<ReadingRangeKey, RangeSpec>> = {
  'reading.fontSize': {
    ...bounds('reading.fontSize', 100, 200),
    step: 5,
    ladder: SCALE_LADDER,
    show: (value) => `${String(value)} %`,
  },
  'reading.lineHeight': {
    ...bounds('reading.lineHeight', 120, 220),
    step: 10,
    show: (value) => `${(value / 100).toFixed(1)} 倍`,
  },
  'reading.maxWidth': {
    ...bounds('reading.maxWidth', 450, 750),
    // 一步是对话正文的一个字（15 像素一个字 ÷ 1.5 倍 = 10 像素）
    step: MEASURE_PX_PER_CHAR / CONVERSATION_MEASURE_RATIO,
    show: measureText,
  },
};

export function isReadingRangeKey(key: string): key is ReadingRangeKey {
  return Object.prototype.hasOwnProperty.call(SPECS, key);
}

export function rangeSpecOf(key: ReadingRangeKey): RangeSpec {
  return SPECS[key];
}

/** 设置里存的值不是数（没设过、坏值）时按默认值画。 */
export function rangeValueOf(key: ReadingRangeKey, value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const fallback = bounds(key, 0, 0).defaultValue;
  return fallback ?? SPECS[key].min;
}

/**
 * 滑杆拖到 next 时落在哪一档：往大拖取不小于它的第一档，往小拖取不大于它的最后一档，
 * 方向键一次走一步也能跨到下一档，不会被吸回原档。没有阶梯的按范围夹住。
 */
export function snapRange(key: ReadingRangeKey, previous: number, next: number): number {
  const spec = SPECS[key];
  const clamped = Math.min(spec.max, Math.max(spec.min, next));
  const ladder = spec.ladder;
  if (ladder === undefined || ladder.length === 0) return clamped;
  if (clamped === previous) return clamped;
  if (clamped > previous) {
    return ladder.find((step) => step >= clamped) ?? ladder[ladder.length - 1] ?? clamped;
  }
  const lower = ladder.filter((step) => step <= clamped);
  return lower[lower.length - 1] ?? ladder[0] ?? clamped;
}

/** 已走过的那一段占轨道多少，写给 --range-fill。 */
export function rangeFill(key: ReadingRangeKey, value: number): string {
  const spec = SPECS[key];
  const span = spec.max - spec.min;
  if (span <= 0) return '0%';
  const ratio = Math.min(1, Math.max(0, (value - spec.min) / span));
  return `${String(Math.round(ratio * 1000) / 10)}%`;
}

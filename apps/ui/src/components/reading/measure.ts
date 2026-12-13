import { definitionOf } from '@feng/contracts';

/** 行宽设置按像素存，换成 em 时一个汉字约占 15 像素：680 像素约 45 字。 */
export const MEASURE_PX_PER_CHAR = 15;

/** 设置里行宽的默认值，取不到时按 680（约 45 字）。 */
export function defaultMaxWidth(): number {
  const value = definitionOf('reading.maxWidth')?.defaultValue;
  return typeof value === 'number' && value > 0 ? value : 680;
}

/** 写给 --reading-measure 的值：设置里填了就按它，没填按默认值。 */
export function readingMeasure(maxWidth: unknown): string {
  const px = typeof maxWidth === 'number' && maxWidth > 0 ? maxWidth : defaultMaxWidth();
  return `${px / MEASURE_PX_PER_CHAR}em`;
}

/** 设置页行宽滑杆旁那句说明，数字跟着滑杆变。 */
export function measureHint(maxWidth: unknown): string {
  const px = typeof maxWidth === 'number' && maxWidth > 0 ? maxWidth : defaultMaxWidth();
  return `每行最多约 ${Math.round(px / MEASURE_PX_PER_CHAR)} 字，窗口窄时自动收窄`;
}

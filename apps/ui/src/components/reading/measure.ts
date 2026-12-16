import { definitionOf } from '@feng/contracts';

/** 行宽设置按像素存，换成 em 时一个汉字约占 15 像素：600 像素是阅读宽度约 40 字、对话正文约 60 字。 */
export const MEASURE_PX_PER_CHAR = 15;

/** 设置里行宽的默认值，取不到时按 600（约 40 字）。 */
export function defaultMaxWidth(): number {
  const value = definitionOf('reading.maxWidth')?.defaultValue;
  return typeof value === 'number' && value > 0 ? value : 600;
}

/** 写给 --reading-measure 的值：设置里填了就按它，没填按默认值。 */
export function readingMeasure(maxWidth: unknown): string {
  const px = typeof maxWidth === 'number' && maxWidth > 0 ? maxWidth : defaultMaxWidth();
  return `${px / MEASURE_PX_PER_CHAR}em`;
}

/**
 * 对话正文比「阅读宽度」宽：成员回答铺满整行减名字槽，整行最宽是阅读宽度 × 1.5 + 名字槽
 * （inbox/activity.css 的 .col-center .flow .entry-row 和 .entry-text），所以对话正文约是阅读宽度的 1.5 倍；
 * 记忆这类整页正文仍按阅读宽度收（reading.css 的 .reading-body）。
 */
export const CONVERSATION_MEASURE_RATIO = 1.5;

/**
 * 设置页行宽滑杆旁那个数：按对话正文换算，一行最多约几个字（600 像素约 60 字）。
 * 改前写「每行最多约 40 字」是按阅读宽度算的，对话正文放宽以后对不上了。
 */
export function measureText(maxWidth: unknown): string {
  const px = typeof maxWidth === 'number' && maxWidth > 0 ? maxWidth : defaultMaxWidth();
  return `对话每行约 ${String(Math.round((px * CONVERSATION_MEASURE_RATIO) / MEASURE_PX_PER_CHAR))} 字`;
}

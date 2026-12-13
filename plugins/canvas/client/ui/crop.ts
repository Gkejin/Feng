/**
 * 裁剪框的算术：框按原图比例记（0~1），拖动、拉角都在这里夹回原图里面。纯函数，单测直接引。
 */
import type { Crop } from './api';

export const FULL: Crop = { x: 0, y: 0, width: 1, height: 1 };
/** 框最小占原图的 2%，再小就看不清、也点不中角了。 */
const MIN = 0.02;

export type Corner = 'nw' | 'ne' | 'sw' | 'se';

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** 整个框平移，碰到原图边就停。 */
export function moveCrop(crop: Crop, dx: number, dy: number): Crop {
  return {
    ...crop,
    x: clamp(crop.x + dx, 0, 1 - crop.width),
    y: clamp(crop.y + dy, 0, 1 - crop.height),
  };
}

/** 拉一个角：对角那个点不动，拉的角夹在原图里，且框不小于最小值。 */
export function resizeCrop(crop: Crop, corner: Corner, dx: number, dy: number): Crop {
  let left = crop.x;
  let top = crop.y;
  let right = crop.x + crop.width;
  let bottom = crop.y + crop.height;
  if (corner === 'nw' || corner === 'sw') left = clamp(left + dx, 0, right - MIN);
  else right = clamp(right + dx, left + MIN, 1);
  if (corner === 'nw' || corner === 'ne') top = clamp(top + dy, 0, bottom - MIN);
  else bottom = clamp(bottom + dy, top + MIN, 1);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** 跟没裁一样（框就是整张图）时返回 true，存的时候就不写 crop。 */
export function isFull(crop: Crop): boolean {
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.0005;
  return near(crop.x, 0) && near(crop.y, 0) && near(crop.width, 1) && near(crop.height, 1);
}

/** 裁完后这块在画布上的宽高：宽不变，高按裁出来那块的比例算。 */
export function sizeFor(
  crop: Crop,
  natural: { readonly width: number; readonly height: number },
  width: number,
): { width: number; height: number } {
  const ratio = (crop.height * natural.height) / (crop.width * natural.width);
  return { width, height: Math.max(24, Math.round(width * ratio)) };
}

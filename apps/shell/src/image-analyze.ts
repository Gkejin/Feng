import { Buffer } from 'node:buffer';

export type ImageColor =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'cyan'
  | 'blue'
  | 'purple'
  | 'pink'
  | 'black'
  | 'white'
  | 'gray';
export type ImageStyle = '鲜艳' | '柔和' | '明亮' | '暗色' | '黑白';

export interface ImageAnalysis {
  width: number;
  height: number;
  color: ImageColor;
  style: ImageStyle;
  /** png 缩略图 data URL；解不出来时是空串。 */
  thumbnail: string;
}

interface NativeBitmap {
  width: number;
  height: number;
  data: Buffer;
}

interface NativeImage {
  createFromBuffer(buffer: Buffer): {
    getSize?(): { width: number; height: number };
    resize(options: { width: number; height: number }): {
      getSize?(): { width: number; height: number };
      toBitmap(): NativeBitmap | Buffer;
      toPNG?(): Buffer;
    };
  };
}

/** 缩略图的最长边，原图更小就按原尺寸出。 */
const THUMBNAIL_MAX_EDGE = 96;

/** 在最长边 maxEdge 内等比缩（不放大）。 */
function fitWithin(
  width: number,
  height: number,
  maxEdge: number,
): { width: number; height: number } {
  const scale = Math.min(maxEdge / width, maxEdge / height, 1);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function rgbToHsv(red: number, green: number, blue: number): [number, number, number] {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let hue = 0;
  if (delta > 0) {
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  return [hue, max === 0 ? 0 : delta / max, max];
}

function colorFromHsv(hue: number, saturation: number, value: number): ImageColor {
  if (value < 0.12) return 'black';
  if (saturation < 0.12) return value > 0.9 ? 'white' : 'gray';
  if (hue < 15 || hue >= 345) return 'red';
  if (hue < 45) return 'orange';
  if (hue < 70) return 'yellow';
  if (hue < 165) return 'green';
  if (hue < 195) return 'cyan';
  if (hue < 255) return 'blue';
  if (hue < 290) return 'purple';
  return 'pink';
}

/** 读原图尺寸，留一份缩略图（PNG data URL），再按缩略图像素的平均 HSV 与饱和度/明度归类。 */
export function analyzeImage(buffer: Uint8Array, nativeImage: NativeImage): ImageAnalysis {
  const source = nativeImage.createFromBuffer(Buffer.from(buffer));
  const original = source.getSize?.();
  if (
    !original ||
    !Number.isInteger(original.width) ||
    !Number.isInteger(original.height) ||
    original.width <= 0 ||
    original.height <= 0
  ) {
    throw new Error('图片尺寸无效');
  }
  const resized = source.resize(fitWithin(original.width, original.height, THUMBNAIL_MAX_EDGE));
  const png = resized.toPNG?.();
  const raw = resized.toBitmap();
  const size = Buffer.isBuffer(raw) ? resized.getSize?.() : undefined;
  const bitmap: NativeBitmap = Buffer.isBuffer(raw)
    ? { width: size?.width ?? 0, height: size?.height ?? 0, data: raw }
    : raw;
  if (
    !Number.isInteger(bitmap.width) ||
    !Number.isInteger(bitmap.height) ||
    bitmap.width <= 0 ||
    bitmap.height <= 0 ||
    bitmap.data.length < bitmap.width * bitmap.height * 4
  ) {
    throw new Error('图片位图数据无效');
  }
  let red = 0;
  let green = 0;
  let blue = 0;
  let saturation = 0;
  let value = 0;
  let count = 0;
  for (let index = 0; index < bitmap.width * bitmap.height; index += 1) {
    const offset = index * 4;
    if (bitmap.data[offset + 3] === 0) continue;
    const r = bitmap.data[offset]!;
    const g = bitmap.data[offset + 1]!;
    const b = bitmap.data[offset + 2]!;
    const hsv = rgbToHsv(r, g, b);
    red += r;
    green += g;
    blue += b;
    saturation += hsv[1];
    value += hsv[2];
    count += 1;
  }
  if (count === 0) throw new Error('图片没有可见像素');
  saturation /= count;
  value /= count;
  const average = rgbToHsv(red / count, green / count, blue / count);
  const color = colorFromHsv(average[0], average[1], average[2]);
  const style: ImageStyle =
    saturation < 0.08
      ? '黑白'
      : value < 0.3
        ? '暗色'
        : saturation >= 0.35
          ? '鲜艳'
          : value > 0.78
            ? '明亮'
            : '柔和';
  return {
    width: original.width,
    height: original.height,
    color,
    style,
    thumbnail:
      png !== undefined && png.length > 0 ? `data:image/png;base64,${png.toString('base64')}` : '',
  };
}

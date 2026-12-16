/**
 * 导出：把图片块按裁剪框、倍率、格式在界面里画成新图（图上的字一起画），交外壳选文件夹写盘。
 * 文件名、尺寸的算法是纯函数，单测直接引；真正画图用浏览器的 canvas。
 */
import type { Crop } from './api';
import { FULL } from './crop';

export type ExportFormat = 'png' | 'jpeg' | 'webp';

export const FORMATS: readonly {
  readonly id: ExportFormat;
  readonly label: string;
  readonly ext: string;
}[] = [
  { id: 'png', label: 'PNG（画质最好，保留透明背景）', ext: 'png' },
  { id: 'jpeg', label: 'JPG（体积小，不带透明）', ext: 'jpg' },
  { id: 'webp', label: 'WebP（体积更小）', ext: 'webp' },
];

export const SCALES: readonly number[] = [1, 2, 3];

/** 导出图最长边上限：再大浏览器的 canvas 可能画不出来。 */
export const MAX_SIDE = 8192;

/** 名字里 Windows 不认的字符换成「-」，首尾空格和点去掉；空了用「画布」。 */
export function safeStem(stem: string): string {
  // 控制字符按码位换，不写进正则（lint 的 no-control-regex 不让）。
  const visible = Array.from(stem, (char) => (char.charCodeAt(0) < 32 ? '-' : char)).join('');
  const cleaned = visible
    .replace(/[<>:"/\\|?*]/g, '-')
    .trim()
    .replace(/[. ]+$/g, '');
  return cleaned === '' ? '画布' : cleaned.slice(0, 60);
}

/** 第 index 张（从 0 数）的文件名：只有一张时不带序号，多张时补零到同样位数。 */
export function fileNameFor(stem: string, index: number, total: number, ext: string): string {
  const base = safeStem(stem);
  if (total <= 1) return `${base}.${ext}`;
  const width = String(total).length;
  return `${base}-${String(index + 1).padStart(width, '0')}.${ext}`;
}

/** 裁出部分在原图上的像素尺寸乘倍率；最长边超上限就等比缩回上限。 */
export function outputSize(
  natural: { readonly width: number; readonly height: number },
  crop: Crop,
  scale: number,
): { width: number; height: number; clamped: boolean } {
  const width = natural.width * crop.width * scale;
  const height = natural.height * crop.height * scale;
  const longest = Math.max(width, height);
  const ratio = longest > MAX_SIDE ? MAX_SIDE / longest : 1;
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
    clamped: ratio < 1,
  };
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('这张图片损坏了或格式不支持，换一张再导'));
    image.src = url;
  });
}

/**
 * 画一张：取裁剪框那块，按倍率画到新画布，编码成 base64（不带 data: 前缀）。
 * paint 在图画好后再往上画（图上的字），box 是整张新图的范围。
 */
export async function renderImage(
  url: string,
  crop: Crop | undefined,
  scale: number,
  format: ExportFormat,
  paint?: (
    context: CanvasRenderingContext2D,
    box: { x: number; y: number; width: number; height: number },
  ) => void,
): Promise<{ base64: string; clamped: boolean }> {
  const image = await loadImage(url);
  const box = crop ?? FULL;
  const size = outputSize({ width: image.naturalWidth, height: image.naturalHeight }, box, scale);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('图片画不出来，重启风再试');
  if (format === 'jpeg') {
    // JPG 不带透明，透明处铺白，免得变成黑底。
    context.fillStyle = 'white';
    context.fillRect(0, 0, size.width, size.height);
  }
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    image,
    box.x * image.naturalWidth,
    box.y * image.naturalHeight,
    box.width * image.naturalWidth,
    box.height * image.naturalHeight,
    0,
    0,
    size.width,
    size.height,
  );
  paint?.(context, { x: 0, y: 0, width: size.width, height: size.height });
  const dataUrl = canvas.toDataURL(`image/${format}`, 0.92);
  const comma = dataUrl.indexOf(',');
  return { base64: comma < 0 ? '' : dataUrl.slice(comma + 1), clamped: size.clamped };
}

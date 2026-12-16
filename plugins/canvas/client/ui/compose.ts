/**
 * 整张画布出一张图：文字块、图片块（按裁剪框，带图上的字）、矢量块、视频块（取当前那一帧的封面）
 * 照画板上的位置摆好，出 PNG、JPG、WebP 或 SVG。只有文字的画布也能导出。
 * 排版和 SVG 拼装是纯函数，单测直接引；真正画图用浏览器的 canvas。
 */
import type { Crop, Label } from './api';
import { FULL } from './crop';
import { MAX_SIDE, type ExportFormat } from './export';

export interface ComposeBlock {
  readonly kind: 'text' | 'image' | 'vector' | 'video';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly text?: string;
  /** 素材的 data URL；视频块给封面帧的 data URL。 */
  readonly url?: string;
  readonly crop?: Crop;
  readonly labels?: readonly Label[];
}

export interface ComposeLook {
  readonly background: string;
  readonly ink: string;
  readonly line: string;
  readonly font: string;
}

/** 画布四周留的边。 */
export const PADDING = 24;
const TEXT_SIZE = 14;
const TEXT_INSET = 12;

/** 整张图的范围：所有块外面再留一圈边。没有块回 null。 */
export function frameOf(
  blocks: readonly ComposeBlock[],
): { x: number; y: number; width: number; height: number } | null {
  if (blocks.length === 0) return null;
  const left = Math.min(...blocks.map((block) => block.x)) - PADDING;
  const top = Math.min(...blocks.map((block) => block.y)) - PADDING;
  const right = Math.max(...blocks.map((block) => block.x + block.width)) + PADDING;
  const bottom = Math.max(...blocks.map((block) => block.y + block.height)) + PADDING;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** 倍率乘上去后最长边超上限就等比缩回。 */
export function scaleFor(frame: { width: number; height: number }, scale: number): number {
  const longest = Math.max(frame.width, frame.height) * scale;
  return longest > MAX_SIDE ? (scale * MAX_SIDE) / longest : scale;
}

/**
 * 文字按宽度折行：有换行照换，一行放不下按字切（中文没有空格可断）。
 * measure 给一段字的宽度；超出高度的行不要，最后一行补省略号。
 */
export function wrapText(
  text: string,
  width: number,
  maxLines: number,
  measure: (value: string) => number,
): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const char of paragraph) {
      if (line !== '' && measure(line + char) > width) {
        lines.push(line);
        line = char;
      } else {
        line += char;
      }
    }
    lines.push(line);
  }
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, Math.max(1, maxLines));
  const last = kept.length - 1;
  kept[last] = `${(kept[last] ?? '').replace(/.$/u, '')}…`;
  return kept;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * 拼一份 SVG：文字块是真文字（能再改、放大不糊），图片按裁剪框裁好嵌进去，图上的字也是文字。
 * measure 用来折行；不给时按每字一个字号宽估。
 */
export function composeSvg(
  blocks: readonly ComposeBlock[],
  look: ComposeLook,
  measure: (value: string) => number = (value) => [...value].length * TEXT_SIZE,
): string {
  const frame = frameOf(blocks) ?? { x: 0, y: 0, width: 1, height: 1 };
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${frame.width}" height="${frame.height}" viewBox="${frame.x} ${frame.y} ${frame.width} ${frame.height}">`,
    `<rect x="${frame.x}" y="${frame.y}" width="${frame.width}" height="${frame.height}" fill="${escapeXml(look.background)}"/>`,
  ];
  blocks.forEach((block, index) => {
    if (block.kind === 'text') {
      const lineHeight = TEXT_SIZE * 1.5;
      const lines = wrapText(
        block.text ?? '',
        block.width - TEXT_INSET * 2,
        Math.max(1, Math.floor((block.height - TEXT_INSET * 2) / lineHeight)),
        measure,
      );
      parts.push(
        `<rect x="${block.x}" y="${block.y}" width="${block.width}" height="${block.height}" rx="8" fill="none" stroke="${escapeXml(look.line)}"/>`,
        `<text font-family="${escapeXml(look.font)}" font-size="${TEXT_SIZE}" fill="${escapeXml(look.ink)}">`,
        ...lines.map(
          (line, row) =>
            `<tspan x="${block.x + TEXT_INSET}" y="${block.y + TEXT_INSET + TEXT_SIZE + row * lineHeight}">${escapeXml(line)}</tspan>`,
        ),
        '</text>',
      );
      return;
    }
    if (block.url === undefined) return;
    const crop = block.crop ?? FULL;
    const clip = `cv-clip-${index}`;
    const fullWidth = block.width / crop.width;
    const fullHeight = block.height / crop.height;
    parts.push(
      `<clipPath id="${clip}"><rect x="${block.x}" y="${block.y}" width="${block.width}" height="${block.height}"/></clipPath>`,
      `<image clip-path="url(#${clip})" x="${block.x - crop.x * fullWidth}" y="${block.y - crop.y * fullHeight}" width="${fullWidth}" height="${fullHeight}" preserveAspectRatio="none" href="${escapeXml(block.url)}"/>`,
    );
    for (const label of block.labels ?? []) {
      const size = Math.max(6, label.size * block.height);
      parts.push(
        `<text x="${block.x + label.x * block.width}" y="${block.y + label.y * block.height}" text-anchor="middle" dominant-baseline="middle" font-family="${escapeXml(look.font)}" font-size="${size}" fill="${escapeXml(label.color ?? look.ink)}">${escapeXml(label.text)}</text>`,
      );
    }
  });
  parts.push('</svg>');
  return parts.join('\n');
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('有一块图打不开，确认素材还在再导'));
    image.src = url;
  });
}

/** 在 2D 画布上画图上的字：字的中心落在 x、y，字高按块高的比例。 */
export function drawLabels(
  context: CanvasRenderingContext2D,
  labels: readonly Label[],
  box: { x: number; y: number; width: number; height: number },
  look: Pick<ComposeLook, 'ink' | 'font'>,
): void {
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  for (const label of labels) {
    context.font = `${Math.max(6, label.size * box.height)}px ${look.font}`;
    context.fillStyle = label.color ?? look.ink;
    context.fillText(label.text, box.x + label.x * box.width, box.y + label.y * box.height);
  }
}

/** 整张画布画成位图，回 base64（不带 data: 前缀）和有没有缩小过。 */
export async function composeBitmap(
  blocks: readonly ComposeBlock[],
  look: ComposeLook,
  scale: number,
  format: Exclude<ExportFormat, never>,
): Promise<{ base64: string; clamped: boolean }> {
  const frame = frameOf(blocks);
  if (frame === null) throw new Error('画布上还没有东西可以导出');
  const ratio = scaleFor(frame, scale);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(frame.width * ratio));
  canvas.height = Math.max(1, Math.round(frame.height * ratio));
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('画布画不出来，重启风再试');
  context.scale(ratio, ratio);
  context.translate(-frame.x, -frame.y);
  context.fillStyle = look.background;
  context.fillRect(frame.x, frame.y, frame.width, frame.height);
  context.imageSmoothingQuality = 'high';
  for (const block of blocks) {
    if (block.kind === 'text') {
      context.strokeStyle = look.line;
      context.beginPath();
      context.roundRect(block.x, block.y, block.width, block.height, 8);
      context.stroke();
      context.font = `${TEXT_SIZE}px ${look.font}`;
      context.fillStyle = look.ink;
      context.textAlign = 'left';
      context.textBaseline = 'alphabetic';
      const lineHeight = TEXT_SIZE * 1.5;
      const lines = wrapText(
        block.text ?? '',
        block.width - TEXT_INSET * 2,
        Math.max(1, Math.floor((block.height - TEXT_INSET * 2) / lineHeight)),
        (value) => context.measureText(value).width,
      );
      lines.forEach((line, row) => {
        context.fillText(
          line,
          block.x + TEXT_INSET,
          block.y + TEXT_INSET + TEXT_SIZE + row * lineHeight,
        );
      });
      continue;
    }
    if (block.url === undefined) continue;
    const image = await loadImage(block.url);
    const crop = block.crop ?? FULL;
    context.drawImage(
      image,
      crop.x * image.naturalWidth,
      crop.y * image.naturalHeight,
      crop.width * image.naturalWidth,
      crop.height * image.naturalHeight,
      block.x,
      block.y,
      block.width,
      block.height,
    );
    drawLabels(context, block.labels ?? [], block, look);
  }
  const dataUrl = canvas.toDataURL(`image/${format}`, 0.92);
  const comma = dataUrl.indexOf(',');
  return { base64: comma < 0 ? '' : dataUrl.slice(comma + 1), clamped: ratio < scale };
}

/** 画板上的配色：从页面上已经画出来的元素取，深浅主题跟着走，不另写颜色。 */
export function lookOf(stage: HTMLElement | null): ComposeLook {
  const root = stage ?? document.body;
  const style = getComputedStyle(root);
  const text = root.querySelector<HTMLElement>('.cv-node-text');
  const node = root.querySelector<HTMLElement>('.cv-node');
  return {
    // 透明底（算出来的颜色最后一位是 0）导出成白底，免得 JPG 变黑。
    background:
      style.backgroundColor === 'transparent' || /,\s*0\)$/u.test(style.backgroundColor)
        ? 'white'
        : style.backgroundColor,
    ink: text === null ? style.color : getComputedStyle(text).color,
    line: node === null ? style.color : getComputedStyle(node).borderTopColor,
    font: style.fontFamily,
  };
}

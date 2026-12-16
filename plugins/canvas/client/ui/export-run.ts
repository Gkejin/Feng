/**
 * 导出台的活：按选的范围把块画成文件（图片、整张画布、视频原件），再交外壳选文件夹写盘。
 * 有直传通道（canvas:exportFiles）就直传，大图不再卡在 64 KB 的命令通道；旧外壳退回命令通道。
 */
import type { PluginHost } from '@host';
import { ask, labelsOf, trimOf } from './api';
import {
  composeBitmap,
  composeSvg,
  drawLabels,
  type ComposeBlock,
  type ComposeLook,
} from './compose';
import { fileNameFor, renderImage, type ExportFormat } from './export';
import type { BoardNode } from './flow-model';
import { posterOf } from './video';

export type ExportScope = 'selected' | 'all' | 'board' | 'videos';
/** 整张画布多一种 SVG：文字还是文字，能再改。 */
export type BoardFormat = ExportFormat | 'svg';

export interface ExportFile {
  readonly fileName: string;
  readonly base64: string;
}

export type SendResult =
  | { readonly kind: 'canceled' }
  | { readonly kind: 'error'; readonly error: string }
  | {
      readonly kind: 'done';
      readonly folder: string;
      readonly written: readonly string[];
      readonly failed: number;
    };

/** 能单张出图的块：图片和矢量。 */
export function isPicture(node: BoardNode): boolean {
  return node.type === 'image' || node.type === 'vector';
}

function srcOf(node: BoardNode): string {
  return typeof node.data.src === 'string' ? node.data.src : '';
}

function boxOf(node: BoardNode): { x: number; y: number; width: number; height: number } {
  return {
    x: Math.round(node.position.x),
    y: Math.round(node.position.y),
    width: Math.round(node.measured?.width ?? node.width ?? 0),
    height: Math.round(node.measured?.height ?? node.height ?? 0),
  };
}

function base64OfDataUrl(url: string): string {
  const comma = url.indexOf(',');
  return comma < 0 ? '' : url.slice(comma + 1);
}

/** 画板上的块换成拼整张图用的：素材读成 data URL，视频取时间条起点那一帧做封面。 */
export async function composeBlocksOf(
  nodes: readonly BoardNode[],
  readUrl: (src: string) => Promise<string>,
): Promise<ComposeBlock[]> {
  const blocks: ComposeBlock[] = [];
  for (const node of nodes) {
    const box = boxOf(node);
    if (node.type === 'text') {
      const text = typeof node.data.text === 'string' ? node.data.text : '';
      blocks.push({ kind: 'text', ...box, text });
      continue;
    }
    const url = await readUrl(srcOf(node));
    if (node.type === 'video') {
      blocks.push({
        kind: 'video',
        ...box,
        url: await posterOf(url, trimOf(node.data.trim)?.start ?? 0),
      });
      continue;
    }
    blocks.push({
      kind: node.type === 'vector' ? 'vector' : 'image',
      ...box,
      url,
      ...(node.data.crop === undefined ? {} : { crop: node.data.crop }),
      labels: labelsOf(node.data.labels),
    });
  }
  return blocks;
}

/** 把选的范围画成要写的文件；clamped 是有几张太大自动缩小了。 */
export async function buildFiles({
  scope,
  nodes,
  picked,
  format,
  scale,
  stem,
  look,
  readUrl,
}: {
  readonly scope: ExportScope;
  /** 画布上全部的块（整张画布用）。 */
  readonly nodes: readonly BoardNode[];
  /** 这次要导的块（图片范围、视频范围用）。 */
  readonly picked: readonly BoardNode[];
  readonly format: BoardFormat;
  readonly scale: number;
  readonly stem: string;
  readonly look: ComposeLook;
  readonly readUrl: (src: string) => Promise<string>;
}): Promise<{ files: ExportFile[]; clamped: number }> {
  if (scope === 'board') {
    const blocks = await composeBlocksOf(nodes, readUrl);
    if (format === 'svg') {
      const svg = composeSvg(blocks, look);
      const bytes = new TextEncoder().encode(svg);
      let binary = '';
      for (let start = 0; start < bytes.length; start += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
      }
      return {
        files: [{ fileName: fileNameFor(stem, 0, 1, 'svg'), base64: btoa(binary) }],
        clamped: 0,
      };
    }
    const drawn = await composeBitmap(blocks, look, scale, format);
    return {
      files: [
        {
          fileName: fileNameFor(stem, 0, 1, format === 'jpeg' ? 'jpg' : format),
          base64: drawn.base64,
        },
      ],
      clamped: drawn.clamped ? 1 : 0,
    };
  }
  if (scope === 'videos') {
    const files = await Promise.all(
      picked.map(async (node, index) => {
        const src = srcOf(node);
        const ext = src.slice(src.lastIndexOf('.') + 1).toLowerCase() || 'mp4';
        return {
          fileName: fileNameFor(stem, index, picked.length, ext),
          base64: base64OfDataUrl(await readUrl(src)),
        };
      }),
    );
    return { files, clamped: 0 };
  }
  const raster: ExportFormat = format === 'svg' ? 'png' : format;
  const ext = raster === 'jpeg' ? 'jpg' : raster;
  let clamped = 0;
  const files: ExportFile[] = [];
  for (const [index, node] of picked.entries()) {
    const url = await readUrl(srcOf(node));
    const labels = labelsOf(node.data.labels);
    const drawn = await renderImage(url, node.data.crop, scale, raster, (context, box) =>
      drawLabels(context, labels, box, look),
    );
    if (drawn.clamped) clamped += 1;
    files.push({ fileName: fileNameFor(stem, index, picked.length, ext), base64: drawn.base64 });
  }
  return { files, clamped };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 外壳或后端回的结果统一成一种。 */
export function sendResultOf(reply: unknown): SendResult {
  if (!isRecord(reply)) return { kind: 'error', error: '导出结果无效' };
  if (typeof reply['error'] === 'string') return { kind: 'error', error: reply['error'] };
  if (reply['canceled'] === true) return { kind: 'canceled' };
  if (typeof reply['folder'] !== 'string' || !Array.isArray(reply['written'])) {
    return { kind: 'error', error: '导出结果无效' };
  }
  return {
    kind: 'done',
    folder: reply['folder'],
    written: reply['written'].filter((item): item is string => typeof item === 'string'),
    failed: Array.isArray(reply['failed']) ? reply['failed'].length : 0,
  };
}

/** 交外壳写盘：有直传通道走直传，没有走命令通道（只适合小图）。 */
export async function sendFiles(
  host: PluginHost,
  name: string,
  files: readonly ExportFile[],
): Promise<SendResult> {
  const direct = host.backend.exportCanvasFiles;
  if (direct !== undefined) return sendResultOf(await direct({ files }));
  const reply = await ask(host, 'canvas.export', { name, files });
  if (!reply.ok) return { kind: 'error', error: reply.error };
  return sendResultOf(reply.fields);
}

/**
 * 右栏预览里的几句话：文件多大、截断了说只显示前多少、二进制和太大的文件不预览怎么说。
 * 单独放一处，界面和单测都引它。
 */
import type { WorkspacePreview } from '@feng/contracts';

/** 字节数写成人看的大小：1023 字节、2.5 KB、3.1 MB。 */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} 字节`;
  if (bytes < 1024 * 1024) return `${trim(bytes / 1024)} KB`;
  return `${trim(bytes / (1024 * 1024))} MB`;
}

function trim(value: number): string {
  return value >= 10 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/u, '');
}

/** 文本截断时预览顶上那句。 */
export function truncatedText(limit: number): string {
  return `文件太长，只显示前 ${sizeText(limit)}`;
}

/** 不画内容时那一句：二进制、太大；能画的回空串。 */
export function previewNote(preview: WorkspacePreview, size: number): string {
  if (preview.kind === 'binary') {
    const type = preview.mime === '' ? '' : `（${preview.mime}）`;
    return `二进制文件${type}，${sizeText(size)}，这里不预览`;
  }
  if (preview.kind === 'too-large') {
    return `文件有 ${sizeText(size)}，超过 ${sizeText(preview.limit)}，这里不预览`;
  }
  if (preview.kind === 'text' && preview.text === '') return '空文件';
  return '';
}

/**
 * 画布放图（Ctrl+V 粘贴、拖进来）用的三件事：字节转 base64、焦点是不是落在能打字的地方、放图结果那行提示。
 * 从 CanvasPage 拆出来，能脱离 React 单独测。
 */
import type { ExportOutcome } from './ExportDialog';

/** 没放进来的一张：文件名和原因（外壳按张判出来的，或界面先认出的「不是图片」）。 */
export interface SkippedFile {
  readonly name: string;
  readonly reason: string;
}

/** 外壳回来的 skipped 列表；旧外壳不带就当空。 */
export function skippedOf(value: unknown): SkippedFile[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null) return [];
    const record = item as Record<string, unknown>;
    const name = typeof record['name'] === 'string' ? record['name'] : '';
    const reason = typeof record['reason'] === 'string' ? record['reason'] : '没放进来';
    return [{ name, reason }];
  });
}

/**
 * 放图结果的一行提示：全成是 ok；有没放进来的是 warn，按原因归拢直说，不让人猜
 * （「2 个超过 50 MB、1 个不是图片或视频」）。
 */
export function placedNote(placed: number, skipped: readonly SkippedFile[]): ExportOutcome | null {
  if (skipped.length > 0) {
    const counts = new Map<string, number>();
    for (const item of skipped) counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
    const reasons = [...counts].map(([reason, count]) => `${count} 个${reason}`).join('，');
    const head = placed > 0 ? `已放入 ${placed} 块；` : '';
    return { text: `${head}没放进来的：${reasons}`, tone: 'warn' };
  }
  return placed > 0 ? { text: `已放入 ${placed} 块`, tone: 'ok' } : null;
}

/** 拖进来的东西里有没有图片或视频：拖动途中只看得到类型，看不到文件名。 */
export type DragKind = 'image' | 'file' | 'web' | null;

export function dragKindOf(transfer: DataTransfer): DragKind {
  const items = Array.from(transfer.items);
  if (items.some((item) => item.kind === 'file' && /^(image|video)\//u.test(item.type)))
    return 'image';
  if (transfer.types.includes('Files')) return 'file';
  // 从网页拖图只带网址不带文件
  if (transfer.types.includes('text/uri-list') || transfer.types.includes('text/html')) {
    return 'web';
  }
  return null;
}

export async function base64Of(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  // 分段转，一次塞几十万个参数进 fromCharCode 会爆调用栈
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

/** 焦点在输入框、文字块里时粘贴的文字归它，画布不抢；剪贴板里是图片时画布照接（文字框放不了图）。 */
export function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest('input, textarea, [contenteditable="true"]') !== null)
  );
}

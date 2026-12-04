/**
 * 画布放图（Ctrl+V 粘贴、拖进来）用的三件事：字节转 base64、焦点是不是落在能打字的地方、放图结果那行提示。
 * 从 CanvasPage 拆出来，能脱离 React 单独测。
 */
import type { ExportOutcome } from './ExportDialog';

/** 放图结果的一行提示：全成是 ok，有没放进来的是 warn。 */
export function placedNote(placed: number, failed: number): ExportOutcome | null {
  if (failed > 0) {
    const head = placed > 0 ? `已放入 ${placed} 张图片，另有` : '有';
    return {
      text: `${head} ${failed} 张没放进来（可能格式不支持、超过 50 MB 或超出 20 张）`,
      tone: 'warn',
    };
  }
  return placed > 0 ? { text: `已放入 ${placed} 张图片`, tone: 'ok' } : null;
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

/** 焦点在输入框、文字块里时粘贴归它，画布不抢。 */
export function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest('input, textarea, [contenteditable="true"]') !== null)
  );
}

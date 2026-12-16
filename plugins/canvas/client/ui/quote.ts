/**
 * 「加到会话」：选中的画布块写成一段说明放进输入框草稿，图片、矢量、视频块的原件挂成附件。
 * 只挂不发，发不发由人定；成员收到后能用画布工具按块编号读、改这张画布。
 * 群聊那边的「添加到会话」（走查 #87）做好后，这里换成调它，说明和附件的写法不变。
 */
import type { Attachment, ComposerDraft } from '@host';
import { blockName, describeBlock } from './block-names';
import type { BoardNode } from './flow-model';

/** 引用这几块的那段说明：先说是哪张画布，再一块一行。 */
export function quoteOf(canvas: string, nodes: readonly BoardNode[]): string {
  if (nodes.length === 0) return '';
  const lines = nodes.map((node) => `- ${blockName(node.type)} ${node.id}：${describeBlock(node)}`);
  return [
    `画布「${canvas}」里选中的 ${nodes.length} 块（可以用画布工具按编号读、改这张画布）：`,
    ...lines,
  ].join('\n');
}

/** 原来的草稿留着，说明接在后面另起一段；附件按路径去重接在后面。 */
export function draftWithQuote(
  existing: ComposerDraft | undefined,
  quote: string,
  files: readonly Attachment[],
): ComposerDraft {
  const text = existing?.text ?? '';
  const before = existing?.attachments ?? [];
  const added = files.filter(
    (file, index) =>
      !before.some((item) => item.path === file.path) &&
      files.findIndex((item) => item.path === file.path) === index,
  );
  return {
    text: text.trim() === '' ? quote : `${text.replace(/\s+$/u, '')}\n\n${quote}`,
    attachments: [...before, ...added],
  };
}

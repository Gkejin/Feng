/**
 * 「添加到会话」：选中的画布块写成一段引用，挂到中栏正在看的那个对话的输入框上，
 * 和时间线上划选后点「添加到会话」走同一条路（输入框服务的 addQuote），框上画成「摘自 画布「名字」：」的引用块；
 * 图片、矢量、视频块的原件挂成附件。只挂不发，发不发由人定；成员收到后能用画布工具按块编号读、改这张画布。
 */
import {
  shownSessionId,
  type Attachment,
  type ChatComposerService,
  type ComposerQuote,
  type WorkspaceService,
} from '@host';
import { blockName, describeBlock } from './block-names';
import type { BoardNode } from './flow-model';
import { draftWithFiles, sendBackKey } from './send-back';

/** 引用这几块：出处写哪张画布，正文先说几块、能怎么用，再一块一行。没选块回 null。 */
export function canvasQuoteOf(canvas: string, nodes: readonly BoardNode[]): ComposerQuote | null {
  if (nodes.length === 0) return null;
  const lines = nodes.map((node) => `- ${blockName(node.type)} ${node.id}：${describeBlock(node)}`);
  return {
    kind: 'add',
    from: `画布「${canvas}」`,
    text: [`选中的 ${nodes.length} 块（可以用画布工具按编号读、改这张画布）：`, ...lines].join(
      '\n',
    ),
  };
}

/**
 * 挂进对话：附件照旧并进草稿，引用交给输入框服务挂成引用块。
 * 新对话还没发第一句、没有会话编号时，引用块按输入框存草稿的写法写进这个群的新对话草稿，打开时一样拆成引用块。
 * 挂上了返回空串；群聊没开、还没有对话、输入框没准备好时返回给人看的原因。
 */
export function addToSession(
  composer: Pick<ChatComposerService, 'addQuote' | 'quoteIntoText'> | undefined,
  workspace: Pick<WorkspaceService, 'store' | 'saveDraft'> | undefined,
  quote: ComposerQuote,
  files: readonly Attachment[],
): string {
  if (workspace === undefined) return '群聊没开，加不进会话：先在插件中心打开群聊';
  const data = workspace.store.getState();
  const key = sendBackKey(data);
  if (key === '') return '还没有对话可以加：先在左栏建一个群';
  if (composer === undefined) return '输入框还没准备好，稍等一下再加';
  const withFiles = draftWithFiles(data.drafts[key], files);
  if (files.length > 0) workspace.saveDraft(key, withFiles);
  if (composer.addQuote(shownSessionId(data), quote)) return '';
  workspace.saveDraft(key, { ...withFiles, text: composer.quoteIntoText(withFiles.text, quote) });
  return '';
}

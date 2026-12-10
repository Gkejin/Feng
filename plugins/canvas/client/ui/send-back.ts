/**
 * 导出结果「发回群聊」（画布参考包第 5 节第四处）：把刚导出的文件挂进最近打开那个对话的输入框草稿，
 * 和回形针选的附件同一种芯片；只挂不发，发不发由人定。
 */
import {
  draftKeyOf,
  shownSessionId,
  type Attachment,
  type ComposerDraft,
  type WorkspaceData,
  type WorkspaceService,
} from '@host';

/** 导出写好的文件路径换成附件芯片：名字取文件名。 */
export function exportedAttachments(written: readonly string[]): Attachment[] {
  return written
    .filter((path) => path !== '')
    .map((path) => ({ name: path.split(/[\\/]/u).pop() ?? path, path }));
}

/** 原来的草稿留着（字和已挂的附件都不动），新的附件接在后面；同一个文件不挂两次。 */
export function draftWithFiles(
  existing: ComposerDraft | undefined,
  files: readonly Attachment[],
): ComposerDraft {
  const before = existing?.attachments ?? [];
  const added = files.filter(
    (file, index) =>
      !before.some((item) => item.path === file.path) &&
      files.findIndex((item) => item.path === file.path) === index,
  );
  return { text: existing?.text ?? '', attachments: [...before, ...added] };
}

/** 发回哪个对话的草稿：中栏正在看的那个；还没发第一句的新对话按群存；一个群都没有返回空串。 */
export function sendBackKey(data: WorkspaceData): string {
  return draftKeyOf(shownSessionId(data), data.activeGroupId);
}

/**
 * 把导出的文件挂进草稿：只调 saveDraft，不发。挂上了返回空串；群聊没开或还没有对话时返回给人看的原因。
 */
export function sendBackDraft(
  workspace: Pick<WorkspaceService, 'store' | 'saveDraft'> | undefined,
  written: readonly string[],
): string {
  if (workspace === undefined) return '群聊没开，发不回去：先在插件中心打开群聊';
  const data = workspace.store.getState();
  const key = sendBackKey(data);
  if (key === '') return '还没有对话可以发回：先在左栏建一个群';
  workspace.saveDraft(key, draftWithFiles(data.drafts[key], exportedAttachments(written)));
  return '';
}

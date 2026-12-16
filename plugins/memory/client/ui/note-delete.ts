/**
 * 记忆页「删除便签」的说法：按钮字、删后提示、冲突和失败时的话。写成纯函数，单测直接引。
 * 删了不弹确认框，删后提示条带「撤回」；撤回走撤回中心「记忆」段同一条路（memory 的 undo 命令）。
 */

/**
 * 按钮就写「删除便签」（走查 84：原来有改动时拖一长串后果）。删了能在提示条和撤回中心找回，
 * 找回的是存过的那版，没保存的改动本来就还没存进去。
 */
export function deleteButtonText(): string {
  return '删除便签';
}

/** 删掉以后提示条那句。 */
export function deletedNoticeText(label: string): string {
  const name = label.trim() === '' ? '没起名的便签' : label.trim();
  return `已删掉便签《${name}》，撤回中心「记忆」里也能找回`;
}

/** 删的时候版本对不上：别处刚改过。 */
export const DELETE_CONFLICT_TEXT = '这条便签刚被别处改过，刷新后再删';

/** 别的原因没删成。 */
export function deleteFailedText(reason: string): string {
  const text = reason.trim() === '' ? '没收到原因' : reason.trim();
  return `没能删除便签：${text}。再点一次「删除便签」试试`;
}

/** 撤回删除时没成。 */
export function restoreFailedText(label: string, reason: string): string {
  const text = reason.trim() === '' ? '没收到原因' : reason.trim();
  return `没能找回便签《${label}》：${text}。到撤回中心「记忆」里再试`;
}

/** 删掉以后记下的那条：撤回要带删除后的版本号。 */
export interface DeletedNote {
  readonly blockId: string;
  readonly label: string;
  readonly version: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 从删除命令的回执里认出删掉的那条：版本号先看 block，没有再看 change。 */
export function deletedNoteOf(
  state: { readonly block?: unknown; readonly change?: unknown },
  blockId: string,
  label: string,
): DeletedNote | null {
  const versionOf = (value: unknown): number | null =>
    isRecord(value) && typeof value['version'] === 'number' ? value['version'] : null;
  const version = versionOf(state.block) ?? versionOf(state.change);
  return version === null ? null : { blockId, label, version };
}

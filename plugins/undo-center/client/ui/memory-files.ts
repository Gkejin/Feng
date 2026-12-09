/**
 * 撤回中心「记忆」一节里的文件旧版：记忆页保存文件前留下的那一版，在这里也能找回。
 * 找回走记忆插件自己的 restoreFileVersion，不走工作副本那套撤回审批。规格见记忆仓库
 * 项目/风/调研/界面参考/记忆页/记忆页.md 第 4 节②。
 */
import type { MemoryUndoItem } from '@feng/contracts';

/** 记忆页保存文件前留下的旧版：撤回中心「记忆」一节也列，找回走记忆插件自己的 restoreFileVersion，不走工作副本审批。 */
export function isMemoryFileItem(item: MemoryUndoItem): boolean {
  return item.kind === 'file' && (item.path ?? '') !== '' && (item.versionId ?? '') !== '';
}

/** 一条记忆撤回记录正文那行：文件写路径和开头片段，便签照旧。 */
export function memoryItemLine(item: MemoryUndoItem): string {
  if (isMemoryFileItem(item)) {
    const excerpt = (item.excerpt ?? item.beforeText).trim();
    return `${item.path ?? ''}${excerpt === '' ? '（上一版是空的）' : `：${excerpt.slice(0, 120)}`}`;
  }
  if (item.deleted === true) return `删掉了便签《${item.label}》`;
  return item.afterText === '' ? '（改成了空白）' : item.afterText.slice(0, 120);
}

/** 写回旧版的命令：带上现在这份的版本号，别处刚改过就回冲突，不悄悄盖掉。 */
export function restoreFilePayload(
  item: MemoryUndoItem,
  documentVersion: string,
  requestId: string,
): Record<string, unknown> {
  return {
    op: 'restoreFileVersion',
    path: item.path ?? '',
    versionId: item.versionId ?? '',
    documentVersion,
    requestId,
  };
}

/** 确认那一句：文件写回前现状也会先存一版，回去以后还能再换回来。 */
export const MEMORY_FILE_CONFIRM = '现在的内容会先存一版，回去以后还能再换回来';

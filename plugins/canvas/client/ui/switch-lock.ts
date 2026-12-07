/**
 * 画布正在导入图片（点「图片」选文件，或粘贴、拖入）时不让换画布：
 * 图片已经进了这张画布的素材文件夹，中途换走，节点就落不到画布上了。
 * 导完或没成都放开；留在当前这张不算换。
 */
export const IMPORT_SWITCH_NOTE = '正在导入图片，导完再换画布';

export function switchBlocked(target: string, current: string, importing: boolean): boolean {
  return importing && target !== current;
}

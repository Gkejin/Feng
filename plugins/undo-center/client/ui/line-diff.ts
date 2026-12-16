/**
 * 撤回中心「看完整差异」：一条写入记录改之前、改之后的全文按行对比，没变的行只留改动前后各 3 行，中间折起来。
 * 按行对比本身在界面工具箱里（@host 的 lineDiff、foldUnchanged），右栏「审阅」也用同一份；这里只管展开区的状态。
 * 规格见记忆仓库 项目/风/调研/界面参考/撤回中心/撤回中心.md 第 4 节「② 看完整差异」。
 */
import type { WorktreeUndoDetail } from '@feng/contracts';
import { foldUnchanged, lineDiff, type DiffBlock } from '@host';

export { foldUnchanged, lineDiff, type DiffBlock, type DiffLine } from '@host';

/** 读全文时展开区写的那句。 */
export const DETAIL_LOADING = '正在读完整内容…';

/**
 * 展开区现在是什么样：在读、读不到（写服务端回的那句人话；命令本身没发出去时 retry 为 true，给「再读一次」）、
 * 读到了（按行对比，改之前没有这个文件另说一句）。
 */
export type DetailView =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly reason: string; readonly retry?: boolean }
  | { readonly kind: 'ready'; readonly created: boolean; readonly blocks: readonly DiffBlock[] };

/**
 * 工作副本推来一份状态，对正展开的那条有什么用：没展开、不是 undoDetail 的回包、回的是别的记录，都回 null 不动；
 * 报错照写服务端那句人话（服务端回的就是给人看的话，不另加前缀）；回了全文就算按行对比、折好没变的行。
 */
export function detailFromState(
  openId: string,
  state: {
    readonly op: string;
    readonly errors: readonly string[];
    readonly undoDetail?: WorktreeUndoDetail;
  },
): DetailView | null {
  if (openId === '' || state.op !== 'undoDetail') return null;
  if (state.errors.length > 0) return { kind: 'failed', reason: state.errors.join('；') };
  const detail = state.undoDetail;
  if (detail?.id !== openId) return null;
  return {
    kind: 'ready',
    created: detail.beforeText === null,
    blocks: foldUnchanged(lineDiff(detail.beforeText ?? '', detail.afterText)),
  };
}

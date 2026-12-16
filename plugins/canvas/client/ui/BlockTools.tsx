/**
 * 各种块共用的两个按钮：「标星」记下挑中的方案，「多方案」照这块复制两份排在右边。
 * 清理没标星的方案在画板工具条上，一次清整张画布。
 */
import { useReactFlow } from '@xyflow/react';
import { useBoardTools } from './board-context';
import { DEFAULT_SIZE, newId, type BoardNode } from './flow-model';
import { variantsOf } from './layout';

/** 多方案一次多复制几份。 */
export const VARIANT_COPIES = 2;

export function BlockTools({ id, starred }: { readonly id: string; readonly starred: boolean }) {
  const flow = useReactFlow<BoardNode>();
  const tools = useBoardTools();

  const branch = (): void => {
    const node = flow.getNode(id);
    if (node === undefined) return;
    const kind = node.type ?? 'text';
    const placed = {
      id: node.id,
      type: kind,
      position: node.position,
      width: node.measured?.width ?? node.width ?? DEFAULT_SIZE[kind].width,
      height: node.measured?.height ?? node.height ?? DEFAULT_SIZE[kind].height,
      data: node.data,
    };
    const ids = Array.from({ length: VARIANT_COPIES }, () => newId(kind));
    const { source, added } = variantsOf(placed, VARIANT_COPIES, ids);
    flow.updateNodeData(id, source, { replace: true });
    tools.addBlocks(added);
    tools.notify(
      `复制了 ${added.length} 份排在右边，挑中的点「标星」，再点「清理没标星的方案」`,
      'ok',
    );
  };

  return (
    <>
      <button
        type="button"
        className="btn"
        aria-pressed={starred}
        onClick={() => flow.updateNodeData(id, { starred: !starred })}
      >
        {starred ? '取消标星' : '标星'}
      </button>
      <button type="button" className="btn" onClick={branch}>
        多方案
      </button>
    </>
  );
}

/**
 * 画布文件里的块和画板上的块互转。块上的数据整份带着走，界面不认得的字段原样存回去，
 * 免得新版风或成员写进来的东西被旧界面存一次就丢了。
 */
import type { Edge, Node } from '@xyflow/react';
import type { NodeData, NodeKind, StoredCanvas, StoredNode } from './api';

export type BoardData = NodeData & Record<string, unknown>;
export type BoardNode = Node<BoardData, NodeKind>;

/** 各种块新建时的默认大小。 */
export const DEFAULT_SIZE: Readonly<Record<NodeKind, { width: number; height: number }>> = {
  text: { width: 240, height: 140 },
  image: { width: 320, height: 320 },
  vector: { width: 320, height: 320 },
  video: { width: 360, height: 240 },
};

export function toFlowNodes(canvas: StoredCanvas): BoardNode[] {
  return canvas.nodes.map((node): BoardNode => {
    const { width, height, ...data } = node.data;
    return {
      id: node.id,
      type: node.type,
      position: node.position,
      width: width ?? DEFAULT_SIZE[node.type].width,
      height: height ?? DEFAULT_SIZE[node.type].height,
      data,
    };
  });
}

export function toStored(nodes: readonly BoardNode[], edges: readonly Edge[]): StoredCanvas {
  return {
    nodes: nodes.map((node): StoredNode => {
      const kind = node.type ?? 'text';
      const fallback = DEFAULT_SIZE[kind];
      return {
        id: node.id,
        type: kind,
        position: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
        data: {
          ...node.data,
          width: Math.round(node.measured?.width ?? node.width ?? fallback.width),
          height: Math.round(node.measured?.height ?? node.height ?? fallback.height),
        },
      };
    }),
    edges: edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target })),
  };
}

export function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** 一组块占的范围（画布坐标）；没有块回 null。 */
export function boundsOf(
  nodes: readonly Pick<BoardNode, 'position' | 'width' | 'height' | 'measured' | 'type'>[],
): { x: number; y: number; width: number; height: number } | null {
  if (nodes.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const node of nodes) {
    const size = DEFAULT_SIZE[node.type ?? 'text'];
    const width = node.measured?.width ?? node.width ?? size.width;
    const height = node.measured?.height ?? node.height ?? size.height;
    left = Math.min(left, node.position.x);
    top = Math.min(top, node.position.y);
    right = Math.max(right, node.position.x + width);
    bottom = Math.max(bottom, node.position.y + height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * 小地图要不要出：画上的东西按当前缩放一屏放不下（宽或高超出可见区域）才出，
 * 一屏看得全时它只是一块挡视线的框。
 */
export function needsMinimap(
  bounds: { width: number; height: number } | null,
  zoom: number,
  view: { width: number; height: number },
): boolean {
  if (bounds === null || view.width <= 0 || view.height <= 0) return false;
  return bounds.width * zoom > view.width || bounds.height * zoom > view.height;
}

/** 画布清单按名字排：存盘不再把刚点的那张挪到最上面，点哪张亮哪张。 */
export function sortedByName<T extends { readonly name: string }>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true }));
}

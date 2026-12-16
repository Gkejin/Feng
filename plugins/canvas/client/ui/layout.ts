/**
 * 画布上成组摆块的纯算法：多方案并排、九宫格切分、常用模板、清理没标星的方案。
 * 只算位置和数据，不碰画板；单测直接引。
 */
import type { Crop, NodeKind } from './api';

export interface Placed {
  readonly id: string;
  readonly type: NodeKind;
  readonly position: { readonly x: number; readonly y: number };
  readonly width: number;
  readonly height: number;
  readonly data: Record<string, unknown>;
}

export interface Box {
  readonly id: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly width: number;
  readonly height: number;
}

const GAP = 40;

/** 方案组的编号：块上 variant.group 是字符串才认。 */
function groupOf(variant: unknown): string | undefined {
  if (typeof variant !== 'object' || variant === null) return undefined;
  const group = (variant as Record<string, unknown>)['group'];
  return typeof group === 'string' && group !== '' ? group : undefined;
}

/**
 * 多方案并排：照原块复制几份排在它右边，每份记上方案组和第几个，原块记成方案一。
 * 回原块该补的数据和新块；新块的 id 由调用方给。
 */
export function variantsOf(
  source: Placed,
  count: number,
  ids: readonly string[],
): { source: Record<string, unknown>; added: Placed[] } {
  const group = groupOf(source.data['variant']) ?? source.id;
  const added = ids.slice(0, Math.max(0, count)).map((id, index): Placed => {
    const data = { ...source.data };
    delete data['starred'];
    return {
      id,
      type: source.type,
      position: {
        x: source.position.x + (index + 1) * (source.width + GAP),
        y: source.position.y,
      },
      width: source.width,
      height: source.height,
      data: { ...data, variant: { group, index: index + 2 } },
    };
  });
  return { source: { ...source.data, variant: { group, index: 1 } }, added };
}

/**
 * 清理没标星的方案：只清方案组里没标星、也没连线的那几块；一组里一个星都没有就整组不动，
 * 免得还没挑就清空。回要删的块 id。
 */
export function unstarredVariants(
  nodes: readonly { readonly id: string; readonly data: Record<string, unknown> }[],
  edges: readonly { readonly source: string; readonly target: string }[],
): string[] {
  const groups = new Map<string, { id: string; starred: boolean }[]>();
  for (const node of nodes) {
    const group = groupOf(node.data['variant']) ?? '';
    if (group === '') continue;
    const list = groups.get(group) ?? [];
    list.push({ id: node.id, starred: node.data['starred'] === true });
    groups.set(group, list);
  }
  const linked = new Set(edges.flatMap((edge) => [edge.source, edge.target]));
  const doomed: string[] = [];
  for (const list of groups.values()) {
    if (!list.some((item) => item.starred)) continue;
    for (const item of list) if (!item.starred && !linked.has(item.id)) doomed.push(item.id);
  }
  return doomed;
}

/**
 * 九宫格切分：一张图按当前裁剪框切成 3×3 九块，每块是原图的一个裁剪框，原图不动；
 * 九块排在原图右边，块间留一道缝。
 */
export function nineGrid(source: Placed, crop: Crop, ids: readonly string[]): Placed[] {
  const cellWidth = Math.max(24, Math.round(source.width / 3));
  const cellHeight = Math.max(24, Math.round(source.height / 3));
  const gap = 8;
  const left = source.position.x + source.width + GAP;
  const out: Placed[] = [];
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      const id = ids[row * 3 + column];
      if (id === undefined) continue;
      const data = { ...source.data };
      delete data['labels'];
      delete data['starred'];
      delete data['variant'];
      out.push({
        id,
        type: 'image',
        position: {
          x: left + column * (cellWidth + gap),
          y: source.position.y + row * (cellHeight + gap),
        },
        width: cellWidth,
        height: cellHeight,
        data: {
          ...data,
          crop: {
            x: crop.x + (column * crop.width) / 3,
            y: crop.y + (row * crop.height) / 3,
            width: crop.width / 3,
            height: crop.height / 3,
          },
        },
      });
    }
  }
  return out;
}

export interface Template {
  readonly id: string;
  readonly label: string;
  /** 模板里的文字块：相对左上角的位置、大小和起头的字；连线按下标连。 */
  readonly blocks: readonly { x: number; y: number; width: number; height: number; text: string }[];
  readonly links: readonly (readonly [number, number])[];
}

/** 常用模板：几块摆好的文字块和连线，起头的字写清这块放什么，放下后照常改。 */
export const TEMPLATES: readonly Template[] = [
  {
    id: 'brief',
    label: '出图要求',
    blocks: [
      { x: 0, y: 0, width: 280, height: 160, text: '要什么：\n给谁看：\n用在哪儿：' },
      { x: 320, y: 0, width: 240, height: 160, text: '风格参考：把参考图拖到这块旁边连上' },
      { x: 600, y: 0, width: 240, height: 160, text: '不要什么：' },
    ],
    links: [
      [0, 1],
      [1, 2],
    ],
  },
  {
    id: 'compare',
    label: '两版对比',
    blocks: [
      { x: 0, y: 0, width: 320, height: 120, text: '方案一：放图或写想法' },
      { x: 360, y: 0, width: 320, height: 120, text: '方案二：放图或写想法' },
      { x: 180, y: 160, width: 320, height: 120, text: '选哪版、为什么：' },
    ],
    links: [
      [0, 2],
      [1, 2],
    ],
  },
  {
    id: 'storyboard',
    label: '四格分镜',
    blocks: [
      { x: 0, y: 0, width: 240, height: 140, text: '第 1 镜：画面、台词、时长' },
      { x: 280, y: 0, width: 240, height: 140, text: '第 2 镜：画面、台词、时长' },
      { x: 560, y: 0, width: 240, height: 140, text: '第 3 镜：画面、台词、时长' },
      { x: 840, y: 0, width: 240, height: 140, text: '第 4 镜：画面、台词、时长' },
    ],
    links: [
      [0, 1],
      [1, 2],
      [2, 3],
    ],
  },
  {
    id: 'poster',
    label: '海报草稿',
    blocks: [
      { x: 0, y: 0, width: 320, height: 100, text: '主标题：' },
      { x: 0, y: 130, width: 320, height: 100, text: '副标题、时间地点：' },
      { x: 360, y: 0, width: 280, height: 230, text: '主图：把图拖进来连到这块' },
    ],
    links: [[0, 2]],
  },
];

/** 模板放到 at 为左上角：回新块和连线，id 由调用方给。 */
export function placeTemplate(
  template: Template,
  at: { x: number; y: number },
  ids: readonly string[],
  edgeIds: readonly string[],
): { nodes: Placed[]; edges: { id: string; source: string; target: string }[] } {
  const nodes = template.blocks.map((block, index): Placed => ({
    id: ids[index] ?? `template-${index}`,
    type: 'text',
    position: { x: Math.round(at.x + block.x), y: Math.round(at.y + block.y) },
    width: block.width,
    height: block.height,
    data: { text: block.text },
  }));
  const edges = template.links.flatMap(([from, to], index) => {
    const source = nodes[from];
    const target = nodes[to];
    if (source === undefined || target === undefined) return [];
    return [{ id: edgeIds[index] ?? `template-e-${index}`, source: source.id, target: target.id }];
  });
  return { nodes, edges };
}

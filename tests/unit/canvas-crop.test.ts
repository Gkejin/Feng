import { describe, expect, it } from 'vitest';
import {
  assetPathOf,
  canvasOf,
  cropOf,
  type Crop,
  type StoredCanvas,
} from '../../plugins/canvas/client/ui/api';
import { FULL, isFull, moveCrop, resizeCrop, sizeFor } from '../../plugins/canvas/client/ui/crop';

const box: Crop = { x: 0.2, y: 0.2, width: 0.6, height: 0.6 };

/** 裁剪框的四个数按小数比，浮点算出来的 0.01999999999999999 也算 0.02。 */
function expectNear(actual: Crop, expected: Crop): void {
  expect(actual.x).toBeCloseTo(expected.x, 10);
  expect(actual.y).toBeCloseTo(expected.y, 10);
  expect(actual.width).toBeCloseTo(expected.width, 10);
  expect(actual.height).toBeCloseTo(expected.height, 10);
}

function imageNode(data: Record<string, unknown>): Record<string, unknown> {
  return { id: 'n1', type: 'image', position: { x: 1, y: 2 }, data };
}

describe('moveCrop 整块平移', () => {
  it('往左上、往右下碰到原图边就停', () => {
    const topLeft = { x: 0.1, y: 0.1, width: 0.2, height: 0.2 };
    expect(moveCrop(topLeft, -0.5, -0.5)).toEqual({ x: 0, y: 0, width: 0.2, height: 0.2 });
    const bottomRight = { x: 0.7, y: 0.7, width: 0.2, height: 0.2 };
    expect(moveCrop(bottomRight, 0.5, 0.5)).toEqual({ x: 0.8, y: 0.8, width: 0.2, height: 0.2 });
  });

  it('负方向照常走，没到边不停', () => {
    expect(moveCrop({ x: 0.5, y: 0.5, width: 0.2, height: 0.1 }, -0.1, -0.2)).toEqual({
      x: 0.4,
      y: 0.3,
      width: 0.2,
      height: 0.1,
    });
  });

  it('超大位移只夹到边上，整张图挪不动', () => {
    expect(moveCrop({ x: 0.5, y: 0.5, width: 0.2, height: 0.2 }, 1e6, -1e6)).toEqual({
      x: 0.8,
      y: 0,
      width: 0.2,
      height: 0.2,
    });
    expect(moveCrop(FULL, 100, 100)).toEqual(FULL);
  });
});

describe('resizeCrop 拉角', () => {
  it('四个角各拉一次，对角那个点不动', () => {
    // 底边 0.8、右边 0.8、左边 0.2、上边 0.2
    expectNear(resizeCrop(box, 'nw', -0.1, -0.1), { x: 0.1, y: 0.1, width: 0.7, height: 0.7 });
    expectNear(resizeCrop(box, 'ne', 0.1, -0.1), { x: 0.2, y: 0.1, width: 0.7, height: 0.7 });
    expectNear(resizeCrop(box, 'sw', -0.1, 0.1), { x: 0.1, y: 0.2, width: 0.7, height: 0.7 });
    expectNear(resizeCrop(box, 'se', 0.1, 0.1), { x: 0.2, y: 0.2, width: 0.7, height: 0.7 });
  });

  it('拉过对角时夹在最小 2%，框不会翻过来', () => {
    expectNear(resizeCrop(box, 'se', -5, -5), { x: 0.2, y: 0.2, width: 0.02, height: 0.02 });
    expectNear(resizeCrop(box, 'nw', 5, 5), { x: 0.78, y: 0.78, width: 0.02, height: 0.02 });
    expectNear(resizeCrop(box, 'ne', -5, 5), { x: 0.2, y: 0.78, width: 0.02, height: 0.02 });
    expectNear(resizeCrop(box, 'sw', 5, -5), { x: 0.78, y: 0.2, width: 0.02, height: 0.02 });
  });

  it('拉出原图被夹回边上', () => {
    expectNear(resizeCrop(box, 'se', 5, 5), { x: 0.2, y: 0.2, width: 0.8, height: 0.8 });
    expectNear(resizeCrop(box, 'nw', -5, -5), { x: 0, y: 0, width: 0.8, height: 0.8 });
    expectNear(resizeCrop(box, 'ne', 5, -5), { x: 0.2, y: 0, width: 0.8, height: 0.8 });
    expectNear(resizeCrop(box, 'sw', -5, 5), { x: 0, y: 0.2, width: 0.8, height: 0.8 });
  });
});

describe('isFull 容差 0.0005 内算整张', () => {
  it('整张和不比 0.0005 差得多的都算', () => {
    expect(isFull(FULL)).toBe(true);
    expect(isFull({ x: 0.0004, y: 0.0004, width: 0.9997, height: 0.9997 })).toBe(true);
  });

  it('差过 0.0005 就不算整张', () => {
    expect(isFull({ x: 0.0006, y: 0, width: 1, height: 1 })).toBe(false);
    expect(isFull({ x: 0, y: 0, width: 0.9994, height: 1 })).toBe(false);
    expect(isFull({ x: 0, y: 0, width: 1, height: 0.98 })).toBe(false);
  });
});

describe('sizeFor 裁完在画布上的宽高', () => {
  it('宽不变，高按裁出来那块的比例算', () => {
    const natural = { width: 1000, height: 500 };
    expect(sizeFor(FULL, natural, 300)).toEqual({ width: 300, height: 150 });
    expect(sizeFor({ x: 0, y: 0, width: 1, height: 0.5 }, natural, 300)).toEqual({
      width: 300,
      height: 75,
    });
    // 只留一半宽：比例翻倍
    expect(sizeFor({ x: 0, y: 0, width: 0.5, height: 1 }, natural, 300)).toEqual({
      width: 300,
      height: 300,
    });
  });

  it('算出来太矮就留 24', () => {
    expect(
      sizeFor({ x: 0, y: 0, width: 1, height: 0.01 }, { width: 1000, height: 100 }, 100),
    ).toEqual({ width: 100, height: 24 });
  });
});

describe('cropOf 收裁剪框', () => {
  it('正常的原样收下，贴着边也在容差里', () => {
    expect(cropOf({ x: 0.1, y: 0.2, width: 0.3, height: 0.4 })).toEqual({
      x: 0.1,
      y: 0.2,
      width: 0.3,
      height: 0.4,
    });
    expect(cropOf({ x: 0.9, y: 0, width: 0.10005, height: 1 })).toEqual({
      x: 0.9,
      y: 0,
      width: 0.10005,
      height: 1,
    });
  });

  it('越界、0 宽、NaN、缺字段都不要', () => {
    expect(cropOf({ x: 0.9, y: 0, width: 0.2, height: 1 })).toBeUndefined();
    expect(cropOf({ x: -0.1, y: 0, width: 0.2, height: 1 })).toBeUndefined();
    expect(cropOf({ x: 0, y: 0.9, width: 1, height: 0.2 })).toBeUndefined();
    expect(cropOf({ x: 0, y: 0, width: 0, height: 1 })).toBeUndefined();
    expect(cropOf({ x: 0, y: 0, width: 1, height: -0.5 })).toBeUndefined();
    expect(cropOf({ x: Number.NaN, y: 0, width: 1, height: 1 })).toBeUndefined();
    expect(cropOf({ x: 0, y: 0, width: 1 })).toBeUndefined();
    expect(cropOf(null)).toBeUndefined();
    expect(cropOf([])).toBeUndefined();
    expect(cropOf('x')).toBeUndefined();
  });
});

describe('assetPathOf 只认素材目录下的相对路径', () => {
  it('素材/ 前缀照收，反斜杠转正斜杠', () => {
    expect(assetPathOf('素材/a.png')).toBe('素材/a.png');
    expect(assetPathOf('素材/子目录/b.png')).toBe('素材/子目录/b.png');
    expect(assetPathOf('素材\\子目录\\b.png')).toBe('素材/子目录/b.png');
  });

  it('带 .. 的、绝对路径的、不带前缀的都不要', () => {
    expect(assetPathOf('素材/../x.png')).toBeUndefined();
    expect(assetPathOf('素材\\..\\x.png')).toBeUndefined();
    expect(assetPathOf('D:/画布/素材/a.png')).toBeUndefined();
    expect(assetPathOf('/素材/a.png')).toBeUndefined();
    expect(assetPathOf('a.png')).toBeUndefined();
    expect(assetPathOf(42)).toBeUndefined();
    expect(assetPathOf(undefined)).toBeUndefined();
  });
});

describe('canvasOf 读图片节点', () => {
  it('src 不合格的整个丢掉，连到它的边也一起丢', () => {
    const empty: StoredCanvas = { nodes: [], edges: [] };
    expect(canvasOf({ nodes: [imageNode({ src: 'a.png' })] })).toEqual(empty);
    expect(canvasOf({ nodes: [imageNode({ src: '素材/../a.png' })] })).toEqual(empty);
    expect(
      canvasOf({
        nodes: [imageNode({ src: 'D:/x/素材/a.png' })],
        edges: [{ id: 'e1', source: 'n1', target: 'n1' }],
      }),
    ).toEqual(empty);
  });

  it('crop 不合格当没裁，合格的照留', () => {
    const noCrop = canvasOf({
      nodes: [
        imageNode({
          src: '素材/a.png',
          crop: { x: 0.5, y: 0.5, width: 0.9, height: 0.9 },
          width: 120,
          height: 80,
        }),
      ],
    });
    expect(noCrop.nodes).toEqual([
      {
        id: 'n1',
        type: 'image',
        position: { x: 1, y: 2 },
        data: { src: '素材/a.png', width: 120, height: 80 },
      },
    ]);

    const kept = canvasOf({
      nodes: [imageNode({ src: '素材/a.png', crop: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } })],
    });
    expect(kept.nodes).toEqual([
      {
        id: 'n1',
        type: 'image',
        position: { x: 1, y: 2 },
        data: { src: '素材/a.png', crop: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } },
      },
    ]);
  });
});

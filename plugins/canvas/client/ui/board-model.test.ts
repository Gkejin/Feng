import { describe, expect, it } from 'vitest';
import { canvasOf } from './api';
import { composeSvg, frameOf, scaleFor, wrapText, type ComposeBlock } from './compose';
import { MAX_SIDE } from './export';
import { boundsOf, needsMinimap, sortedByName, toFlowNodes, toStored } from './flow-model';
import {
  nineGrid,
  placeTemplate,
  TEMPLATES,
  unstarredVariants,
  variantsOf,
  type Placed,
} from './layout';
import { draftWithQuote, quoteOf } from './quote';
import { colorsIn, hexOfCss, normalizeColor, recolor } from './svg-colors';
import { gridOf, kindOfAsset } from './use-board-import';
import { clockOf, spanOf, stitchOrder } from './video';

const LOOK = { background: 'white', ink: 'black', line: 'gray', font: 'sans-serif' };

describe('画布文件和画板互转', () => {
  it('四种块都认；不认得的字段原样存回去，存一次不丢成员写进来的东西', () => {
    const canvas = canvasOf({
      nodes: [
        {
          id: 't',
          type: 'text',
          position: { x: 1, y: 2 },
          data: { text: '要求', note: '成员加的' },
        },
        { id: 'v', type: 'vector', position: { x: 0, y: 0 }, data: { src: '素材/a.svg' } },
        {
          id: 'm',
          type: 'video',
          position: { x: 0, y: 0 },
          data: { src: '素材/a.mp4', trim: { start: 1, end: 3 } },
        },
        {
          id: 'i',
          type: 'image',
          position: { x: 0, y: 0 },
          data: {
            src: '素材/a.png',
            labels: [{ id: 'l', text: '标题', x: 0.5, y: 0.5, size: 0.08 }],
            starred: true,
          },
        },
        { id: 'x', type: 'video', position: { x: 0, y: 0 }, data: {} },
      ],
      edges: [{ id: 'e', source: 't', target: 'i' }],
    });
    expect(canvas.nodes.map((node) => node.type)).toEqual(['text', 'vector', 'video', 'image']);
    const stored = toStored(toFlowNodes(canvas), canvas.edges);
    expect(stored.nodes[0]?.data).toMatchObject({
      text: '要求',
      note: '成员加的',
      width: 240,
      height: 140,
    });
    expect(stored.nodes[2]?.data).toMatchObject({ trim: { start: 1, end: 3 } });
    expect(stored.nodes[3]?.data).toMatchObject({ starred: true, labels: [{ text: '标题' }] });
    expect(stored.edges).toEqual([{ id: 'e', source: 't', target: 'i' }]);
  });

  it('清单按名字排，数字按大小排：存盘不再把刚点的那张挪到最上面', () => {
    expect(
      sortedByName([{ name: '画布10' }, { name: '测试' }, { name: '画布2' }]).map(
        (item) => item.name,
      ),
    ).toEqual(['测试', '画布2', '画布10']);
  });

  it('小地图：一屏看得全不出，放不下才出', () => {
    const view = { width: 800, height: 600 };
    const nodes = [
      { type: 'text' as const, position: { x: 0, y: 0 }, width: 240, height: 140 },
      { type: 'text' as const, position: { x: 600, y: 300 }, width: 240, height: 140 },
    ];
    const bounds = boundsOf(nodes);
    expect(bounds).toEqual({ x: 0, y: 0, width: 840, height: 440 });
    expect(needsMinimap(bounds, 1, view)).toBe(true);
    expect(needsMinimap(bounds, 0.5, view)).toBe(false);
    expect(needsMinimap(null, 1, view)).toBe(false);
  });
});

describe('整张画布出图', () => {
  const blocks: ComposeBlock[] = [
    { kind: 'text', x: 0, y: 0, width: 200, height: 80, text: '只有文字也能导 <好>' },
    { kind: 'text', x: 300, y: 100, width: 100, height: 60, text: '' },
  ];

  it('范围是所有块外面再留一圈边', () => {
    expect(frameOf(blocks)).toEqual({ x: -24, y: -24, width: 448, height: 208 });
    expect(frameOf([])).toBeNull();
  });

  it('倍率乘上去超上限就等比缩回', () => {
    expect(scaleFor({ width: 1000, height: 500 }, 2)).toBe(2);
    expect(scaleFor({ width: MAX_SIDE, height: 10 }, 2)).toBe(1);
  });

  it('文字按宽度折行，放不下的最后一行补省略号', () => {
    const measure = (value: string): number => [...value].length * 10;
    expect(wrapText('一二三四五', 30, 5, measure)).toEqual(['一二三', '四五']);
    expect(wrapText('一二三四五六七', 30, 2, measure)).toEqual(['一二三', '四五…']);
  });

  it('SVG 里文字还是文字，特殊字符转义', () => {
    const svg = composeSvg(blocks, LOOK);
    expect(svg).toContain('只有文字也能导 &lt;好&gt;');
    expect(svg.startsWith('<svg')).toBe(true);
  });
});

describe('方案、九宫格、模板', () => {
  const source: Placed = {
    id: 'a',
    type: 'image',
    position: { x: 0, y: 0 },
    width: 300,
    height: 300,
    data: { src: '素材/a.png', starred: true },
  };

  it('多方案：复制两份排在右边，同一组编号，副本不带星', () => {
    const { source: marked, added } = variantsOf(source, 2, ['b', 'c']);
    expect(marked['variant']).toEqual({ group: 'a', index: 1 });
    expect(added.map((item) => [item.id, item.position.x])).toEqual([
      ['b', 340],
      ['c', 680],
    ]);
    expect(added[0]?.data['starred']).toBeUndefined();
  });

  it('清理没标星的：只清有星的组里没星、没连线的；整组没星不动', () => {
    const nodes = [
      { id: 'a', data: { variant: { group: 'g', index: 1 }, starred: true } },
      { id: 'b', data: { variant: { group: 'g', index: 2 } } },
      { id: 'c', data: { variant: { group: 'g', index: 3 } } },
      { id: 'd', data: { variant: { group: 'h', index: 1 } } },
      { id: 'e', data: { variant: { group: 'h', index: 2 } } },
    ];
    expect(unstarredVariants(nodes, [{ source: 'c', target: 'x' }])).toEqual(['b']);
  });

  it('九宫格：按裁剪框切成 9 块，原图不动', () => {
    const cells = nineGrid(source, { x: 0, y: 0, width: 0.9, height: 0.9 }, [...'123456789']);
    expect(cells).toHaveLength(9);
    expect(cells[4]?.data['crop']).toEqual({ x: 0.3, y: 0.3, width: 0.3, height: 0.3 });
    expect(cells.every((cell) => cell.position.x > source.width)).toBe(true);
  });

  it('模板放下来是几块文字和连线', () => {
    const template = TEMPLATES.find((item) => item.id === 'storyboard');
    expect(template).toBeDefined();
    if (template === undefined) return;
    const placed = placeTemplate(
      template,
      { x: 100, y: 50 },
      ['a', 'b', 'c', 'd'],
      ['e1', 'e2', 'e3'],
    );
    expect(placed.nodes.map((node) => node.position)).toEqual([
      { x: 100, y: 50 },
      { x: 380, y: 50 },
      { x: 660, y: 50 },
      { x: 940, y: 50 },
    ]);
    expect(placed.edges).toEqual([
      { id: 'e1', source: 'a', target: 'b' },
      { id: 'e2', source: 'b', target: 'c' },
      { id: 'e3', source: 'c', target: 'd' },
    ]);
  });
});

describe('加到会话', () => {
  it('选中的块写成一段说明接在原来的草稿后面，附件去重', () => {
    const nodes = toFlowNodes(
      canvasOf({
        nodes: [
          { id: 't1', type: 'text', position: { x: 0, y: 0 }, data: { text: '要暖色' } },
          {
            id: 'i1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: { src: '素材/a.png', crop: { x: 0, y: 0, width: 0.5, height: 1 } },
          },
        ],
        edges: [],
      }),
    );
    const quote = quoteOf('海报', nodes);
    expect(quote).toContain('画布「海报」里选中的 2 块');
    expect(quote).toContain('- 文字块 t1：要暖色');
    expect(quote).toContain('- 图片块 i1：素材/a.png（裁剪过）');
    const file = { name: 'a.png', path: 'D:/画布/海报/素材/a.png' };
    const draft = draftWithQuote({ text: '看一下', attachments: [file] }, quote, [file, file]);
    expect(draft.text).toBe(`看一下\n\n${quote}`);
    expect(draft.attachments).toEqual([file]);
  });
});

describe('矢量改色', () => {
  const svg =
    '<svg><rect fill="#F00" stroke="black"/><circle style="fill: #ff0000; stroke:none"/><path fill="url(#g)"/></svg>';

  it('认出用到的颜色，按出现次数排', () => {
    expect(colorsIn(svg)).toEqual(['#ff0000', '#000000']);
    expect(normalizeColor('White')).toBe('#ffffff');
    expect(hexOfCss('rgb(18, 52, 86)')).toBe('#123456');
  });

  it('整份换色，渐变引用不动', () => {
    const next = recolor(svg, new Map([['#ff0000', '#00ff00']]));
    expect(colorsIn(next)).toContain('#00ff00');
    expect(next).not.toMatch(/#f00|#ff0000/iu);
    expect(next).toContain('url(#g)');
  });
});

describe('放素材', () => {
  it('按扩展名分块', () => {
    expect(kindOfAsset('素材/a.SVG')).toBe('vector');
    expect(kindOfAsset('素材/a.mp4')).toBe('video');
    expect(kindOfAsset('素材/a.webm')).toBe('video');
    expect(kindOfAsset('素材/a.png')).toBe('image');
  });

  it('一批排成网格，高按原图比例；落点压着旧块往右下错开', () => {
    const placed = gridOf(
      [{ src: '素材/a.png', width: 640, height: 320 }, { src: '素材/b.mp4' }],
      { x: 0, y: 0 },
      (x, y) => x === -372 && y === -120,
    );
    expect(placed.map((item) => [item.type, item.width, item.height])).toEqual([
      ['image', 320, 160],
      ['video', 360, 240],
    ]);
    expect(placed[0]?.position).toEqual({ x: -340, y: -88 });
  });
});

describe('视频时间条和拼接', () => {
  it('时间写成分:秒', () => {
    expect(clockOf(75.25)).toBe('1:15.3');
    expect(clockOf(Number.NaN)).toBe('0:00.0');
  });

  it('没设时间条是整段，超出时长按时长算', () => {
    expect(spanOf(undefined, 10)).toEqual({ start: 0, end: 10 });
    expect(spanOf({ start: 2, end: 30 }, 10)).toEqual({ start: 2, end: 10 });
    expect(spanOf({ start: 8, end: 3 }, 10)).toEqual({ start: 8, end: 8 });
  });

  it('拼接顺着连线走，没连线的按从左到右接在后面', () => {
    const clips = [
      { id: 'a', x: 500, y: 0 },
      { id: 'b', x: 0, y: 0 },
      { id: 'c', x: 900, y: 0 },
    ];
    expect(stitchOrder(clips, [{ source: 'a', target: 'b' }])).toEqual(['a', 'b', 'c']);
    expect(stitchOrder(clips, [])).toEqual(['b', 'a', 'c']);
  });
});

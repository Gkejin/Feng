import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface CanvasNode {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: Record<string, unknown>;
}

interface CanvasEdge {
  id: string;
  source: string;
  target: string;
}

interface Canvas {
  version: number;
  name: string;
  createdAt: string;
  updatedAt: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

type ParseResult =
  { ok: true; canvas: Canvas; droppedNodes: number } | { ok: false; error: string };

type SaveResult = { ok: true; canvas: Canvas } | { ok: false; error: string };

/** 假 fs：照 ctx.fs(scope) 的 ScopedFs 口径给读写、列目录、建目录、改名、存在性。 */
interface ScopedFsLike {
  readText(path: string): Promise<string>;
  size(path: string): Promise<number>;
  writeText(path: string, text: string): Promise<void>;
  list(path: string): Promise<string[]>;
  exists?(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  rename?(from: string, to: string): Promise<void>;
}

interface CanvasStore {
  CANVAS_FILE: string;
  ASSETS_DIR: string;
  canvasNameValid: (name: string) => boolean;
  canvasPaths: (root: string, name: string) => { dir: string; file: string; assets: string };
  parseCanvas: (text: string) => ParseResult;
  serializeCanvas: (canvas: Canvas) => string;
  toAssetRelative: (dir: string, absPath: string) => string | null;
  toAssetAbsolute: (dir: string, relPath: string) => string | null;
  listCanvases: (
    fs: ScopedFsLike,
    root: string,
  ) => Promise<{ ok: false; error: string } | { name: string; updatedAt: string }[]>;
  loadCanvas: (fs: ScopedFsLike, root: string, name: string) => Promise<ParseResult>;
  saveCanvas: (fs: ScopedFsLike, root: string, name: string, canvas: Canvas) => Promise<SaveResult>;
  createCanvas: (fs: ScopedFsLike, root: string, name: string) => Promise<SaveResult>;
}

const storeUrl = new URL('../../plugins/canvas/server/store.mjs', import.meta.url).href;
const {
  CANVAS_FILE,
  ASSETS_DIR,
  canvasNameValid,
  canvasPaths,
  parseCanvas,
  serializeCanvas,
  toAssetRelative,
  toAssetAbsolute,
  listCanvases,
  loadCanvas,
  saveCanvas,
  createCanvas,
} = (await import(storeUrl)) as CanvasStore;

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-store-'));
  tempDirs.push(dir);
  return dir;
}

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  vi.useRealTimers();
});

interface MakeFsOptions {
  readonly withRename?: boolean;
  readonly withExists?: boolean;
  readonly failList?: boolean;
  readonly failWrite?: boolean;
}

function makeFs(root: string, options: MakeFsOptions = {}): ScopedFsLike {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const key = (p: string): string => resolve(p);
  const addDirs = (p: string): void => {
    let current = key(p);
    dirs.add(current);
    for (let i = 0; i < 32; i += 1) {
      const parent = resolve(current, '..');
      if (parent === current) break;
      dirs.add(parent);
      current = parent;
    }
  };
  addDirs(root);
  const children = (dir: string): string[] => {
    const base = key(dir);
    const prefix = base.endsWith(sep) ? base : base + sep;
    const names = new Set<string>();
    for (const entry of [...dirs, ...files.keys()]) {
      if (!entry.startsWith(prefix)) continue;
      const rest = entry.slice(prefix.length);
      const first = rest.split(/[\\/]/)[0];
      if (first) names.add(first);
    }
    return [...names];
  };
  const fake: ScopedFsLike = {
    readText(p) {
      const text = files.get(key(p));
      return text === undefined ? Promise.reject(new Error('ENOENT: ' + p)) : Promise.resolve(text);
    },
    size(p) {
      const text = files.get(key(p));
      return text === undefined
        ? Promise.reject(new Error('ENOENT: ' + p))
        : Promise.resolve(text.length);
    },
    writeText(p, text) {
      if (options.failWrite === true) return Promise.reject(new Error('写盘失败'));
      files.set(key(p), text);
      addDirs(resolve(key(p), '..'));
      return Promise.resolve();
    },
    list(p) {
      if (options.failList === true) return Promise.reject(new Error('列目录失败'));
      return Promise.resolve(children(p));
    },
    exists(p) {
      const k = key(p);
      return Promise.resolve(files.has(k) || dirs.has(k));
    },
    mkdir(p) {
      addDirs(p);
      return Promise.resolve();
    },
  };
  if (options.withRename === true) {
    fake.rename = (from, to) => {
      const text = files.get(key(from));
      if (text === undefined) return Promise.reject(new Error('ENOENT'));
      files.set(key(to), text);
      files.delete(key(from));
      addDirs(resolve(key(to), '..'));
      return Promise.resolve();
    };
  }
  if (options.withExists === false) {
    delete fake.exists;
  }
  return fake;
}

function sampleCanvas(overrides: Partial<Canvas> = {}): Canvas {
  return {
    version: 1,
    name: '示例',
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-02T00:00:00.000Z',
    nodes: [
      { id: 'n1', type: 'text', position: { x: 10, y: 20 }, data: { text: '你好' } },
      { id: 'n2', type: 'image', position: { x: 0, y: 0 }, data: { asset: '素材/a.png' } },
    ],
    edges: [{ id: 'e1', source: 'n1', target: 'n2' }],
    ...overrides,
  };
}

describe('canvasNameValid', () => {
  it('接受常见合法名字', () => {
    expect(canvasNameValid('我的画布')).toBe(true);
    expect(canvasNameValid('a.b')).toBe(true);
    expect(canvasNameValid('.x')).toBe(true);
    expect(canvasNameValid('字'.repeat(60))).toBe(true);
  });

  it('拒空、超长、分隔符、..、结尾空格或点', () => {
    expect(canvasNameValid('')).toBe(false);
    expect(canvasNameValid('   ')).toBe(false);
    expect(canvasNameValid('字'.repeat(61))).toBe(false);
    expect(canvasNameValid('a/b')).toBe(false);
    expect(canvasNameValid('a\\b')).toBe(false);
    expect(canvasNameValid('a..b')).toBe(false);
    expect(canvasNameValid('abc ')).toBe(false);
    expect(canvasNameValid('abc.')).toBe(false);
    expect(canvasNameValid(123 as unknown as string)).toBe(false);
  });

  it('拒 Windows 保留名（含扩展名与大小写）', () => {
    for (const name of [
      'CON',
      'con',
      'CON.txt',
      'PRN',
      'AUX',
      'NUL',
      'COM1',
      'COM9',
      'LPT1',
      'LPT9',
    ]) {
      expect(canvasNameValid(name)).toBe(false);
    }
    expect(canvasNameValid('COM0')).toBe(true);
    expect(canvasNameValid('CONSOLE')).toBe(true);
  });
});

describe('canvasPaths', () => {
  it('按 root/名字 组织目录、画布文件与素材目录', () => {
    const root = makeTempDir();
    const paths = canvasPaths(root, '画布甲');
    expect(paths.dir).toBe(join(root, '画布甲'));
    expect(paths.file).toBe(join(root, '画布甲', CANVAS_FILE));
    expect(paths.assets).toBe(join(root, '画布甲', ASSETS_DIR));
  });
});

describe('parseCanvas 与 serializeCanvas', () => {
  it('完整画布两格缩进往返', () => {
    const canvas = sampleCanvas();
    const text = serializeCanvas(canvas);
    expect(text).toContain('\n  "version"');
    const parsed = parseCanvas(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.canvas).toEqual(canvas);
    expect(parsed.droppedNodes).toBe(0);
  });

  it('未知 type 节点丢掉并计数', () => {
    const text = JSON.stringify({
      version: 1,
      name: 'x',
      createdAt: 'a',
      updatedAt: 'b',
      nodes: [
        { id: 'ok', type: 'text', position: { x: 1, y: 2 }, data: {} },
        { id: 'bad', type: 'sticker', position: { x: 0, y: 0 }, data: {} },
      ],
      edges: [],
    });
    const parsed = parseCanvas(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.droppedNodes).toBe(1);
    expect(parsed.canvas.nodes.map((node) => node.id)).toEqual(['ok']);
  });

  it('data 缺失补空对象，已有 data 原样保留', () => {
    const parsed = parseCanvas(
      JSON.stringify({
        version: 1,
        name: 'x',
        createdAt: 'a',
        updatedAt: 'b',
        nodes: [
          { id: 'n1', type: 'text', position: { x: 1, y: 2 } },
          { id: 'n2', type: 'image', position: { x: 3, y: 4 }, data: { asset: '素材/x.png' } },
        ],
        edges: [],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.canvas.nodes[0]?.data).toEqual({});
    expect(parsed.canvas.nodes[1]?.data).toEqual({ asset: '素材/x.png' });
  });

  it.each([
    ['坏 JSON', '{'],
    ['非对象', '[]'],
    ['版本不对', JSON.stringify({ version: 2 })],
    [
      '名字缺失',
      JSON.stringify({ version: 1, createdAt: 'a', updatedAt: 'b', nodes: [], edges: [] }),
    ],
    ['时间缺失', JSON.stringify({ version: 1, name: 'x', nodes: [], edges: [] })],
    [
      '节点不是数组',
      JSON.stringify({
        version: 1,
        name: 'x',
        createdAt: 'a',
        updatedAt: 'b',
        nodes: {},
        edges: [],
      }),
    ],
    [
      '连线不是数组',
      JSON.stringify({
        version: 1,
        name: 'x',
        createdAt: 'a',
        updatedAt: 'b',
        nodes: [],
        edges: {},
      }),
    ],
    [
      '节点不是对象',
      JSON.stringify({
        version: 1,
        name: 'x',
        createdAt: 'a',
        updatedAt: 'b',
        nodes: [1],
        edges: [],
      }),
    ],
    [
      '节点 id 无效',
      JSON.stringify({
        version: 1,
        name: 'x',
        createdAt: 'a',
        updatedAt: 'b',
        nodes: [{ id: '', type: 'text', position: { x: 0, y: 0 } }],
        edges: [],
      }),
    ],
    [
      '节点位置无效',
      JSON.stringify({
        version: 1,
        name: 'x',
        createdAt: 'a',
        updatedAt: 'b',
        nodes: [{ id: 'n', type: 'text', position: { x: 'a', y: 0 } }],
        edges: [],
      }),
    ],
    [
      '连线格式无效',
      JSON.stringify({
        version: 1,
        name: 'x',
        createdAt: 'a',
        updatedAt: 'b',
        nodes: [],
        edges: [{ id: 'e', source: 'a' }],
      }),
    ],
  ])('%s 返回 ok:false 且不抛', (_label, text) => {
    const parsed = parseCanvas(text);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toBeTypeOf('string');
  });
});

describe('素材相对路径换算', () => {
  it('绝对值与相对值互转，正斜杠和反斜杠都认', () => {
    const root = makeTempDir();
    const paths = canvasPaths(root, '画布甲');
    const abs = join(paths.assets, 'a.png');
    expect(toAssetRelative(paths.dir, abs)).toBe('素材/a.png');
    expect(toAssetAbsolute(paths.dir, '素材/a.png')).toBe(abs);
    expect(toAssetAbsolute(paths.dir, '素材\\a.png')).toBe(abs);
    expect(toAssetAbsolute(paths.dir, '素材/子目录/b.jpg')).toBe(
      join(paths.assets, '子目录', 'b.jpg'),
    );
  });

  it('拒绝对路径、..、逃出目录、不在素材下', () => {
    const root = makeTempDir();
    const paths = canvasPaths(root, '画布甲');
    expect(toAssetAbsolute(paths.dir, '/tmp/a.png')).toBeNull();
    expect(toAssetAbsolute(paths.dir, '素材/../a.png')).toBeNull();
    expect(toAssetAbsolute(paths.dir, '其它/a.png')).toBeNull();
    expect(toAssetAbsolute(paths.dir, '素材')).toBeNull();
    expect(toAssetAbsolute(paths.dir, '')).toBeNull();
    expect(toAssetAbsolute(123 as unknown as string, '素材/a.png')).toBeNull();
    expect(toAssetRelative(paths.dir, join(paths.dir, '其它', 'a.png'))).toBeNull();
    expect(toAssetRelative(paths.dir, join(root, 'a.png'))).toBeNull();
    expect(toAssetRelative(paths.dir, '素材/a.png')).toBeNull();
    expect(toAssetRelative(123 as unknown as string, paths.assets)).toBeNull();
  });
});

describe('listCanvases', () => {
  it('列出含有效画布的子目录并按 updatedAt 倒序，坏文件跳过', async () => {
    const root = makeTempDir();
    const fs = makeFs(root, { withRename: true });
    const older = sampleCanvas({ name: '旧', updatedAt: '2024-01-01T00:00:00.000Z' });
    const newer = sampleCanvas({ name: '新', updatedAt: '2024-03-01T00:00:00.000Z' });
    await fs.writeText(canvasPaths(root, '旧').file, serializeCanvas(older));
    await fs.writeText(canvasPaths(root, '新').file, serializeCanvas(newer));
    await fs.writeText(canvasPaths(root, '坏的').file, '{坏');
    await fs.mkdir(join(root, '空目录'));

    const list = await listCanvases(fs, root);
    expect(list).toEqual([
      { name: '新', updatedAt: '2024-03-01T00:00:00.000Z' },
      { name: '旧', updatedAt: '2024-01-01T00:00:00.000Z' },
    ]);
  });

  it('root 列不出来时回 ok:false 并带原因，不吞成空表', async () => {
    const root = makeTempDir();
    const fs = makeFs(root, { failList: true });
    const result = await listCanvases(fs, root);
    expect(Array.isArray(result)).toBe(false);
    if (Array.isArray(result)) return;
    expect(result.ok).toBe(false);
    expect(result.error).toContain('列目录失败');
  });
});

describe('loadCanvas', () => {
  it('读回画布', async () => {
    const root = makeTempDir();
    const fs = makeFs(root);
    const canvas = sampleCanvas();
    await fs.writeText(canvasPaths(root, '甲').file, serializeCanvas(canvas));
    const result = await loadCanvas(fs, root, '甲');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.canvas).toEqual(canvas);
  });

  it('名字不合法或文件不存在都返回 ok:false', async () => {
    const root = makeTempDir();
    const fs = makeFs(root);
    expect((await loadCanvas(fs, root, '..')).ok).toBe(false);
    expect((await loadCanvas(fs, root, '没有')).ok).toBe(false);
  });
});

describe('saveCanvas', () => {
  it('写临时文件再改名覆盖，更新 updatedAt 并建素材目录', async () => {
    const root = makeTempDir();
    const fs = makeFs(root, { withRename: true });
    const canvas = sampleCanvas({ updatedAt: '旧时间' });
    const result = await saveCanvas(fs, root, '乙', canvas);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.canvas.updatedAt).not.toBe('旧时间');
    expect(result.canvas.createdAt).toBe(canvas.createdAt);
    const paths = canvasPaths(root, '乙');
    expect(await fs.exists?.(paths.file)).toBe(true);
    expect(await fs.exists?.(paths.file + '.tmp')).toBe(false);
    expect(await fs.exists?.(paths.assets)).toBe(true);
    expect((await loadCanvas(fs, root, '乙')).ok).toBe(true);
  });

  it('fs 没有 rename 时直接写目标文件', async () => {
    const root = makeTempDir();
    const fs = makeFs(root);
    const result = await saveCanvas(fs, root, '丙', sampleCanvas());
    expect(result.ok).toBe(true);
    expect(await fs.exists?.(canvasPaths(root, '丙').file)).toBe(true);
  });

  it('名字或内容不合法返回 ok:false', async () => {
    const root = makeTempDir();
    const fs = makeFs(root);
    expect((await saveCanvas(fs, root, 'CON', sampleCanvas())).ok).toBe(false);
    expect((await saveCanvas(fs, root, '丁', 'not a canvas' as unknown as Canvas)).ok).toBe(false);
  });

  it('写盘失败返回 ok:false 并带异常文案', async () => {
    const root = makeTempDir();
    const failing = makeFs(root, { failWrite: true });
    expect((await saveCanvas(failing, root, '戊', sampleCanvas())).ok).toBe(false);
    const fs = makeFs(root);
    fs.writeText = () => {
      throw new Error('字符串错误');
    };
    const result = await saveCanvas(fs, root, '写入异常', sampleCanvas());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('字符串错误');
  });
});

describe('createCanvas', () => {
  it('新建空画布并建素材目录', async () => {
    const root = makeTempDir();
    const fs = makeFs(root, { withRename: true });
    const result = await createCanvas(fs, root, '新建');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.canvas.name).toBe('新建');
    expect(result.canvas.nodes).toEqual([]);
    expect(result.canvas.edges).toEqual([]);
    expect(result.canvas.createdAt).toBe(result.canvas.updatedAt);
    expect(await fs.exists?.(canvasPaths(root, '新建').assets)).toBe(true);
  });

  it('同名已存在返回 ok:false', async () => {
    const root = makeTempDir();
    const fs = makeFs(root, { withRename: true });
    expect((await createCanvas(fs, root, '重复')).ok).toBe(true);
    expect((await createCanvas(fs, root, '重复')).ok).toBe(false);
  });

  it('名字不合法返回 ok:false', async () => {
    const root = makeTempDir();
    const fs = makeFs(root);
    expect((await createCanvas(fs, root, 'A/B')).ok).toBe(false);
  });

  it('没有 exists 时用 size 判重', async () => {
    const root = makeTempDir();
    const fs = makeFs(root, { withRename: true, withExists: false });
    expect((await createCanvas(fs, root, '判重')).ok).toBe(true);
    expect((await createCanvas(fs, root, '判重')).ok).toBe(false);
  });

  it('写盘失败返回 ok:false', async () => {
    const root = makeTempDir();
    const fs = makeFs(root, { failWrite: true });
    expect((await createCanvas(fs, root, '失败')).ok).toBe(false);
  });
});

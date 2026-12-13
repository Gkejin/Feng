import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createCanvasImportHost,
  isCanvasImagePath,
  MAX_CANVAS_IMPORT_BYTES,
  PICK_DIALOG_TITLE,
  PICK_MEMORY_FILE,
  pickStartDir,
  type CanvasImportDialog,
  type CanvasImportFs,
} from './canvas-import';

const ROOT = 'D:/数据/canvas/画布';
const CANVAS = '我的画布';
const MEMORY = join(dirname(ROOT), PICK_MEMORY_FILE);

interface FakeEntry {
  readonly size: number;
  readonly link?: boolean;
  readonly bytes?: Uint8Array;
}

/** 假 fs：登记过的路径才有；拷贝和写入记在同一张表里，不碰真实磁盘。 */
function fakeFs(entries: Record<string, FakeEntry>) {
  const table = new Map<string, FakeEntry>(Object.entries(entries));
  table.set(join(ROOT, CANVAS, '画布.json'), { size: 2 });
  const copied: string[] = [];
  const fs: CanvasImportFs = {
    lstat: (path) =>
      table.has(path)
        ? Promise.resolve({ isSymbolicLink: () => table.get(path)?.link === true })
        : Promise.reject(new Error('没有')),
    stat: (path) =>
      table.has(path)
        ? Promise.resolve({ size: table.get(path)?.size ?? 0 })
        : Promise.reject(new Error('没有')),
    exists: (path) => Promise.resolve(table.has(path)),
    mkdir: () => Promise.resolve(),
    copyFile: (from, to) => {
      copied.push(to);
      table.set(to, table.get(from) ?? { size: 0 });
      return Promise.resolve();
    },
    readFile: (path) => {
      const entry = table.get(path);
      return entry === undefined
        ? Promise.reject(new Error('没有'))
        : Promise.resolve(entry.bytes ?? new Uint8Array([1]));
    },
    writeFile: (path, bytes) => {
      table.set(path, { size: bytes.length, bytes });
      return Promise.resolve();
    },
  };
  return { fs, table, copied };
}

const nativeImage = {
  createFromBuffer: () => ({ getSize: () => ({ width: 400, height: 300 }) }),
};

function memoryOf(table: Map<string, FakeEntry>): Record<string, string> {
  const bytes = table.get(MEMORY)?.bytes;
  return bytes === undefined
    ? {}
    : (JSON.parse(Buffer.from(bytes).toString('utf8')) as Record<string, string>);
}

describe('对话里的图片路径放进画布', () => {
  it('图片路径拷进素材，带宽高，记下这张图的文件夹', async () => {
    const source = 'D:/成员产出/销量图.png';
    const { fs, table } = fakeFs({ [source]: { size: 1000 } });
    const host = createCanvasImportHost({
      canvasRoot: ROOT,
      dialog: { showOpenDialog: () => Promise.reject(new Error('不该弹')) },
      fs,
      nativeImage,
      now: () => 1,
    });
    const result = await host.putAssets({ canvas: CANVAS, paths: [source] });
    expect(result.skipped).toEqual([]);
    expect(result.files).toEqual([
      { fileName: '销量图.png', relative: '素材/1-销量图.png', width: 400, height: 300 },
    ]);
    expect(memoryOf(table)).toEqual({ placed: 'D:/成员产出' });
  });

  it('不是图片、超过 50 MB、是符号链接、不是完整路径的都拒收，不拷', async () => {
    const { fs, copied } = fakeFs({
      'D:/产出/报告.html': { size: 10 },
      'D:/产出/大图.png': { size: MAX_CANVAS_IMPORT_BYTES + 1 },
      'D:/产出/链接.png': { size: 10, link: true },
    });
    const host = createCanvasImportHost({
      canvasRoot: ROOT,
      dialog: { showOpenDialog: () => Promise.reject(new Error('不该弹')) },
      fs,
      nativeImage,
    });
    const result = await host.putAssets({
      canvas: CANVAS,
      paths: ['D:/产出/报告.html', 'D:/产出/大图.png', 'D:/产出/链接.png', '产出/相对.png'],
    });
    expect(result.files).toEqual([]);
    expect(result.skipped.map((item) => item.reason)).toEqual([
      '只能放图片（PNG、JPG、JPEG、WEBP、GIF、SVG）',
      '单张超过 50 MB',
      '不跟随符号链接',
      '不是本机完整路径',
    ]);
    expect(copied).toEqual([]);
  });

  it('扩展名判断不分大小写，没扩展名的不算', () => {
    expect(isCanvasImagePath('D:/a/B.JPG')).toBe(true);
    expect(isCanvasImagePath('D:/a/b.svg')).toBe(true);
    expect(isCanvasImagePath('D:/a/b.pdf')).toBe(false);
    expect(isCanvasImagePath('D:/a/png')).toBe(false);
  });
});

describe('选图窗起始目录', () => {
  it('先取上次选图的文件夹，没有取上次放进画布的，都没有不给', () => {
    expect(pickStartDir({ picked: 'D:/甲', placed: 'D:/乙' })).toBe('D:/甲');
    expect(pickStartDir({ placed: 'D:/乙' })).toBe('D:/乙');
    expect(pickStartDir({})).toBeUndefined();
  });

  it('选图窗带标题和起始目录，选完记下这次的文件夹', async () => {
    const source = 'E:/图库/封面.jpg';
    const { fs, table } = fakeFs({ [source]: { size: 10 } });
    await fs.writeFile?.(MEMORY, Buffer.from(JSON.stringify({ placed: 'D:/成员产出' }), 'utf8'));
    const seen: { title: string; defaultPath?: string }[] = [];
    const dialog: CanvasImportDialog = {
      showOpenDialog: (options) => {
        seen.push({
          title: options.title,
          ...(options.defaultPath === undefined ? {} : { defaultPath: options.defaultPath }),
        });
        return Promise.resolve({ canceled: false, filePaths: [source] });
      },
    };
    const host = createCanvasImportHost({ canvasRoot: ROOT, dialog, fs, nativeImage });
    const first = await host.run({ canvas: CANVAS });
    expect('files' in first && first.files).toHaveLength(1);
    expect(seen[0]).toEqual({ title: PICK_DIALOG_TITLE, defaultPath: 'D:/成员产出' });
    expect(memoryOf(table)).toEqual({ placed: 'D:/成员产出', picked: 'E:/图库' });
    await host.run({ canvas: CANVAS });
    expect(seen[1]?.defaultPath).toBe('E:/图库');
  });

  it('记录文件坏了就当没记过，选图窗从系统默认开', async () => {
    const { fs } = fakeFs({});
    await fs.writeFile?.(MEMORY, Buffer.from('不是 JSON', 'utf8'));
    let start: string | undefined = 'x';
    const host = createCanvasImportHost({
      canvasRoot: ROOT,
      dialog: {
        showOpenDialog: (options) => {
          start = options.defaultPath;
          return Promise.resolve({ canceled: true, filePaths: [] });
        },
      },
      fs,
      nativeImage,
    });
    expect(await host.run({ canvas: CANVAS })).toEqual({ canceled: true });
    expect(start).toBeUndefined();
  });
});

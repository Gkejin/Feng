import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createCanvasImportHost,
  MAX_CANVAS_IMPORT_BYTES,
  type CanvasImportDialog,
  type CanvasImportFs,
  type CanvasImportHostDeps,
  type CanvasImportNativeImage,
} from '../../apps/shell/src/canvas-import';

const DATA = 'D:/数据';
const CANVAS = '我的画布';
const ASSETS = join(DATA, CANVAS, '素材');

interface FakeFile {
  readonly bytes: Uint8Array;
}

/** 假 fs：只认登记过的路径；写盘写进同一张表，不碰真实磁盘。 */
function fakeFs(initial: Record<string, FakeFile> = {}) {
  const files = new Map<string, FakeFile>(Object.entries(initial));
  const api: CanvasImportFs = {
    lstat: () => Promise.reject(new Error('未用')),
    stat: () => Promise.reject(new Error('未用')),
    exists: (path) => Promise.resolve(files.has(path)),
    mkdir: () => Promise.resolve(),
    copyFile: () => Promise.reject(new Error('未用')),
    readFile: (path) => {
      const file = files.get(path);
      return file === undefined
        ? Promise.reject(new Error('找不到文件'))
        : Promise.resolve(file.bytes);
    },
    writeFile: (path, bytes) => {
      files.set(path, { bytes });
      return Promise.resolve();
    },
  };
  return { api, files };
}

const dialog: CanvasImportDialog = {
  showOpenDialog: () => Promise.resolve({ canceled: true, filePaths: [] }),
};
/** 假的 nativeImage：svg（以 < 开头）读不到宽高，其余给固定尺寸。 */
const nativeImage: CanvasImportNativeImage = {
  createFromBuffer(buffer) {
    if (buffer[0] === 0x3c) return {};
    return { getSize: () => ({ width: 320, height: 240 }) };
  },
};

function deps(
  fs: CanvasImportFs,
  overrides: Partial<CanvasImportHostDeps> = {},
): CanvasImportHostDeps {
  return { canvasRoot: DATA, dialog, fs, nativeImage, now: () => 1700000000000, ...overrides };
}

function withCanvas(extra: Record<string, FakeFile> = {}): Record<string, FakeFile> {
  return { [join(DATA, CANVAS, '画布.json')]: { bytes: new Uint8Array([1]) }, ...extra };
}

function png(): string {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
}

describe('canvasPutAsset 直接落盘', () => {
  it('把 base64 图片写进素材目录，回原名、相对路径和宽高', async () => {
    const fs = fakeFs(withCanvas());
    const result = await createCanvasImportHost(deps(fs.api)).putAssets({
      canvas: CANVAS,
      files: [{ fileName: '贴进来的图.png', base64: png() }],
    });
    expect(result).toEqual({
      files: [
        {
          fileName: '贴进来的图.png',
          relative: '素材/1700000000000-贴进来的图.png',
          width: 320,
          height: 240,
        },
      ],
      skipped: [],
    });
    expect(fs.files.get(join(ASSETS, '1700000000000-贴进来的图.png'))?.bytes[0]).toBe(0x89);
  });

  it('撞名加 -1，不覆盖已有文件', async () => {
    const existing = join(ASSETS, '1700000000000-图.png');
    const fs = fakeFs(withCanvas({ [existing]: { bytes: new Uint8Array([9]) } }));
    const result = await createCanvasImportHost(deps(fs.api)).putAssets({
      canvas: CANVAS,
      files: [{ fileName: '图.png', base64: png() }],
    });
    expect(result.files[0]?.relative).toBe('素材/1700000000000-图-1.png');
    expect(fs.files.get(existing)?.bytes[0]).toBe(9);
  });

  it('超过 20 张：前 20 张照放，其余记「一次最多放 20 张」', async () => {
    const fs = fakeFs(withCanvas());
    const host = createCanvasImportHost(deps(fs.api));
    const many = Array.from({ length: 21 }, (_, i) => ({
      fileName: `图${i + 1}.png`,
      base64: png(),
    }));
    const result = await host.putAssets({ canvas: CANVAS, files: many });
    expect(result.files).toHaveLength(20);
    expect(result.skipped).toEqual([{ name: '图21.png', reason: '一次最多放 20 张' }]);
  });

  it('单张超过 50 MB 跳过，其余照放', async () => {
    const fs = fakeFs(withCanvas());
    const host = createCanvasImportHost(deps(fs.api));
    const huge = 'A'.repeat(Math.ceil((MAX_CANVAS_IMPORT_BYTES * 4) / 3) + 4);
    const result = await host.putAssets({
      canvas: CANVAS,
      files: [
        { fileName: '小1.png', base64: png() },
        { fileName: '大.png', base64: huge },
        { fileName: '小2.png', base64: png() },
      ],
    });
    expect(result.files.map((f) => f.fileName)).toEqual(['小1.png', '小2.png']);
    expect(result.skipped).toEqual([{ name: '大.png', reason: '超过 50 MB' }]);
  });

  it('格式不支持的跳过，其余照放', async () => {
    const fs = fakeFs(withCanvas());
    const host = createCanvasImportHost(deps(fs.api));
    const result = await host.putAssets({
      canvas: CANVAS,
      files: [
        { fileName: 'a.png', base64: png() },
        { fileName: '说明.txt', base64: 'bm90IGltYWdl' },
        { fileName: 'b.webp', base64: png() },
      ],
    });
    expect(result.files.map((f) => f.fileName)).toEqual(['a.png', 'b.webp']);
    expect(result.skipped[0]?.reason).toContain('只能放图片或视频（');
  });

  it('非法画布名拒：.. 和路径分隔符都不落盘', async () => {
    const fs = fakeFs(withCanvas());
    const host = createCanvasImportHost(deps(fs.api));
    await expect(
      host.putAssets({ canvas: 'a..b', files: [{ fileName: '图.png', base64: png() }] }),
    ).rejects.toThrow('画布名不能包含 ..');
    await expect(
      host.putAssets({ canvas: 'D:/abs', files: [{ fileName: '图.png', base64: png() }] }),
    ).rejects.toThrow('画布名不能包含路径分隔符');
    expect([...fs.files.keys()].some((path) => path.includes(ASSETS))).toBe(false);
  });

  it('画布不存在是整体错误，中文 throw，一张都不放', async () => {
    const fs = fakeFs();
    const host = createCanvasImportHost(deps(fs.api));
    await expect(
      host.putAssets({ canvas: '没建过的画布', files: [{ fileName: '图.png', base64: png() }] }),
    ).rejects.toThrow('画布不存在');
    expect([...fs.files.keys()].some((path) => path.includes(ASSETS))).toBe(false);
  });

  it('列表格式不对是整体错误，中文 throw', async () => {
    const fs = fakeFs(withCanvas());
    const host = createCanvasImportHost(deps(fs.api));
    await expect(
      host.putAssets({ canvas: CANVAS, files: '不是列表' as unknown as never }),
    ).rejects.toThrow('素材文件列表不合法');
  });
});

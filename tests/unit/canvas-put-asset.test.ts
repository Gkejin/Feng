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
    expect(result).toEqual([
      {
        fileName: '贴进来的图.png',
        relative: '素材/1700000000000-贴进来的图.png',
        width: 320,
        height: 240,
      },
    ]);
    expect(fs.files.get(join(ASSETS, '1700000000000-贴进来的图.png'))?.bytes[0]).toBe(0x89);
  });

  it('撞名加 -1，不覆盖已有文件', async () => {
    const existing = join(ASSETS, '1700000000000-图.png');
    const fs = fakeFs(withCanvas({ [existing]: { bytes: new Uint8Array([9]) } }));
    const result = await createCanvasImportHost(deps(fs.api)).putAssets({
      canvas: CANVAS,
      files: [{ fileName: '图.png', base64: png() }],
    });
    expect(result[0]?.relative).toBe('素材/1700000000000-图-1.png');
    expect(fs.files.get(existing)?.bytes[0]).toBe(9);
  });

  it('超过 20 张、单张超过 50 MiB 都拒', async () => {
    const fs = fakeFs(withCanvas());
    const host = createCanvasImportHost(deps(fs.api));
    const many = Array.from({ length: 21 }, () => ({ fileName: '图.png', base64: png() }));
    await expect(host.putAssets({ canvas: CANVAS, files: many })).rejects.toThrow('20 张上限');
    const huge = 'A'.repeat(Math.ceil((MAX_CANVAS_IMPORT_BYTES * 4) / 3) + 4);
    await expect(
      host.putAssets({ canvas: CANVAS, files: [{ fileName: '大.png', base64: huge }] }),
    ).rejects.toThrow('50 MB');
  });

  it('非法画布名拒：.. 和绝对路径都不落盘', async () => {
    const fs = fakeFs(withCanvas());
    const host = createCanvasImportHost(deps(fs.api));
    await expect(
      host.putAssets({ canvas: 'a..b', files: [{ fileName: '图.png', base64: png() }] }),
    ).rejects.toThrow('..');
    await expect(
      host.putAssets({ canvas: 'D:/abs', files: [{ fileName: '图.png', base64: png() }] }),
    ).rejects.toThrow();
    expect([...fs.files.keys()].some((path) => path.includes(ASSETS))).toBe(false);
  });
});

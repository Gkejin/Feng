import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  canvasNameError,
  canvasNameValid,
  createCanvasImportHost,
  MAX_CANVAS_IMPORT_BYTES,
  safeAssetName,
  type CanvasImportDialog,
  type CanvasImportFs,
  type CanvasImportHostDeps,
  type CanvasImportNativeImage,
} from '../../apps/shell/src/canvas-import';

const DATA = 'D:/数据';
const CANVAS = '我的画布';
const CANVAS_DIR = join(DATA, CANVAS);
const ASSETS = join(CANVAS_DIR, '素材');

interface FakeFile {
  readonly size: number;
  readonly link?: boolean;
  readonly bytes?: Uint8Array;
}

/** 假 fs：只认登记过的路径；拷贝写进同一张表，不碰真实磁盘。 */
function fakeFs(initial: Record<string, FakeFile> = {}, dirs: readonly string[] = []) {
  const files = new Map<string, FakeFile>(Object.entries(initial));
  const made = new Set<string>(dirs);
  const copied: { from: string; to: string }[] = [];
  const api: CanvasImportFs = {
    lstat(path) {
      const file = files.get(path);
      return file === undefined
        ? Promise.reject(new Error('找不到文件'))
        : Promise.resolve({ isSymbolicLink: () => file.link === true });
    },
    stat(path) {
      const file = files.get(path);
      return file === undefined
        ? Promise.reject(new Error('找不到文件'))
        : Promise.resolve({ size: file.size });
    },
    exists(path) {
      return Promise.resolve(files.has(path) || made.has(path));
    },
    mkdir(path) {
      made.add(path);
      return Promise.resolve();
    },
    copyFile(from, to) {
      const file = files.get(from);
      if (file === undefined) return Promise.reject(new Error('找不到文件'));
      files.set(to, file);
      copied.push({ from, to });
      return Promise.resolve();
    },
    readFile(path) {
      const file = files.get(path);
      return file === undefined
        ? Promise.reject(new Error('找不到文件'))
        : Promise.resolve(file.bytes ?? new Uint8Array());
    },
  };
  return { api, files, made, copied };
}

function fakeDialog(result: { canceled: boolean; filePaths: readonly string[] }) {
  const calls: Record<string, unknown>[] = [];
  const api: CanvasImportDialog = {
    showOpenDialog(options) {
      calls.push({ ...options });
      return Promise.resolve(result);
    },
  };
  return { api, calls };
}

/** 假的 nativeImage：svg（以 < 开头）读不到宽高，其余给固定尺寸。 */
const nativeImage: CanvasImportNativeImage = {
  createFromBuffer(buffer) {
    if (buffer[0] === 0x3c) return {};
    return { getSize: () => ({ width: 640, height: 480 }) };
  },
};

function hostDeps(
  dialog: CanvasImportDialog,
  fs: CanvasImportFs,
  overrides: Partial<CanvasImportHostDeps> = {},
): CanvasImportHostDeps {
  return { canvasRoot: DATA, dialog, fs, nativeImage, now: () => 1700000000000, ...overrides };
}

function withCanvas(extra: Record<string, FakeFile> = {}): Record<string, FakeFile> {
  return { [join(CANVAS_DIR, '画布.json')]: { size: 2 }, ...extra };
}

describe('画布导入宿主实现', () => {
  it('画布名照画布插件那套校验：空、超长、分隔符、..、保留名、结尾空格点都拒', () => {
    expect(canvasNameValid(CANVAS)).toBe(true);
    expect(canvasNameError('')).toBe('画布名不能为空');
    expect(canvasNameError('   ')).toBe('画布名不能为空');
    expect(canvasNameError('长'.repeat(61))).toBe('画布名最多 60 字');
    expect(canvasNameError('a/b')).toBe('画布名不能包含路径分隔符');
    expect(canvasNameError('a\\b')).toBe('画布名不能包含路径分隔符');
    expect(canvasNameError('a..b')).toBe('画布名不能包含 ..');
    expect(canvasNameError('CON')).toBe('画布名不能用系统保留名');
    expect(canvasNameError('con.txt')).toBe('画布名不能用系统保留名');
    expect(canvasNameError('名字 ')).toBe('画布名不能以空格或点结尾');
    expect(canvasNameError('名字.')).toBe('画布名不能以空格或点结尾');
    expect(safeAssetName('a/b:c?*.png')).toBe('b-c--.png');
  });

  it('画布不存在或名字不合法时抛错，对话框都不弹', async () => {
    const dialog = fakeDialog({ canceled: false, filePaths: [] });
    const fs = fakeFs();
    await expect(
      createCanvasImportHost(hostDeps(dialog.api, fs.api)).run({ canvas: '没有的画布' }),
    ).rejects.toThrow('画布不存在');
    await expect(
      createCanvasImportHost(hostDeps(dialog.api, fs.api)).run({ canvas: 'a/b' }),
    ).rejects.toThrow('路径分隔符');
    expect(dialog.calls).toHaveLength(0);
  });

  it('对话框取消回 canceled，不建素材目录', async () => {
    const dialog = fakeDialog({ canceled: true, filePaths: [] });
    const fs = fakeFs(withCanvas());
    const result = await createCanvasImportHost(hostDeps(dialog.api, fs.api)).run({
      canvas: CANVAS,
    });
    expect(result).toEqual({ canceled: true });
    expect(fs.made.has(ASSETS)).toBe(false);
  });

  it('对话框只开图片、可多选，拷进素材并回新文件名和宽高', async () => {
    const src = 'D:/选图/我的图.png';
    const dialog = fakeDialog({ canceled: false, filePaths: [src] });
    const fs = fakeFs(withCanvas({ [src]: { size: 1024, bytes: new Uint8Array([0x89, 0x50]) } }));
    const result = await createCanvasImportHost(hostDeps(dialog.api, fs.api)).run({
      canvas: CANVAS,
    });
    expect(dialog.calls[0]).toMatchObject({
      properties: ['openFile', 'multiSelections'],
      filters: [{ extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'] }],
    });
    expect(result).toEqual({
      files: [{ relative: '素材/1700000000000-我的图.png', width: 640, height: 480 }],
      skipped: [],
    });
    expect(fs.copied[0]?.to).toBe(join(ASSETS, '1700000000000-我的图.png'));
  });

  it('svg 读不到宽高就只回相对路径；符号链接、超大文件跳过并记原因', async () => {
    const svg = 'D:/选图/画.svg';
    const link = 'D:/选图/快捷.png';
    const huge = 'D:/选图/巨大.png';
    const dialog = fakeDialog({ canceled: false, filePaths: [svg, link, huge] });
    const fs = fakeFs(
      withCanvas({
        [svg]: { size: 10, bytes: new TextEncoder().encode('<svg></svg>') },
        [link]: { size: 10, link: true },
        [huge]: { size: MAX_CANVAS_IMPORT_BYTES + 1 },
      }),
    );
    const result = await createCanvasImportHost(hostDeps(dialog.api, fs.api)).run({
      canvas: CANVAS,
    });
    expect(result).toEqual({
      files: [{ relative: '素材/1700000000000-画.svg' }],
      skipped: [
        { name: '快捷.png', reason: '不跟随符号链接' },
        { name: '巨大.png', reason: '单张超过 50 MB' },
      ],
    });
  });

  it('撞名加序号，不覆盖已有文件；超过 20 张的跳过', async () => {
    const sources = Array.from({ length: 21 }, (_, i) => `D:/选图/图${i}.png`);
    const initial = withCanvas({
      [join(ASSETS, '1700000000000-图0.png')]: { size: 1 },
    });
    for (const source of sources) initial[source] = { size: 1 };
    const dialog = fakeDialog({ canceled: false, filePaths: sources });
    const fs = fakeFs(initial);
    const result = await createCanvasImportHost(hostDeps(dialog.api, fs.api)).run({
      canvas: CANVAS,
    });
    const files = 'files' in result ? result.files : [];
    expect(files).toHaveLength(20);
    expect(files[0]).toEqual({
      relative: '素材/1700000000000-图0-1.png',
      width: 640,
      height: 480,
    });
    const skipped = 'skipped' in result ? result.skipped : [];
    expect(skipped).toEqual([{ name: '图20.png', reason: '超过 20 张上限' }]);
  });
});

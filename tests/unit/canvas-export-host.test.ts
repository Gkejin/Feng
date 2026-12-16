import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  canvasExportFileNameError,
  createCanvasExportHost,
  type CanvasExportDialog,
  type CanvasExportFs,
} from '../../apps/shell/src/canvas-export';

const FOLDER = 'D:/导出';

function base64(text: string): string {
  return Buffer.from(text).toString('base64');
}

function fakeFs(existing: readonly string[] = []) {
  const files = new Map<string, Uint8Array>();
  for (const p of existing) files.set(p, new Uint8Array());
  const dirs = new Set<string>();
  const api: CanvasExportFs = {
    exists: (p) => Promise.resolve(files.has(p) || dirs.has(p)),
    mkdir: (p) => {
      dirs.add(p);
      return Promise.resolve();
    },
    writeFile: (p, bytes) => {
      files.set(p, bytes);
      return Promise.resolve();
    },
  };
  return { api, files, dirs };
}

function fakeDialog(result: { canceled: boolean; filePaths: readonly string[] }) {
  const calls: Record<string, unknown>[] = [];
  const api: CanvasExportDialog = {
    showOpenDialog(options) {
      calls.push({ ...options });
      return Promise.resolve(result);
    },
  };
  return { api, calls };
}

function makeHost(
  result: { canceled: boolean; filePaths: readonly string[] },
  existing: readonly string[] = [],
) {
  const dialog = fakeDialog(result);
  const fs = fakeFs(existing);
  const openPath = vi.fn();
  const host = createCanvasExportHost({ dialog: dialog.api, fs: fs.api, openPath });
  return { host, dialog, fs, openPath };
}

describe('画布导出宿主实现', () => {
  it('只认 文件名.png/.jpg/.jpeg/.webp，路径分隔符、..、非法字符、保留名一律拒', () => {
    expect(canvasExportFileNameError('图.png')).toBeNull();
    expect(canvasExportFileNameError('图.jpg')).toBeNull();
    expect(canvasExportFileNameError('图.jpeg')).toBeNull();
    expect(canvasExportFileNameError('图.webp')).toBeNull();
    expect(canvasExportFileNameError('图.gif')).toContain('只认');
    expect(canvasExportFileNameError('a/b.png')).toContain('路径分隔符');
    expect(canvasExportFileNameError('a\\b.png')).toContain('路径分隔符');
    expect(canvasExportFileNameError('a..b.png')).toContain('..');
    expect(canvasExportFileNameError('a:b.png')).toContain('非法字符');
    expect(canvasExportFileNameError('CON.png')).toContain('保留名');
    expect(canvasExportFileNameError('a.png ')).toContain('空格或点');
  });

  it('取消回 canceled，不建目录也不打开文件夹', async () => {
    const h = makeHost({ canceled: true, filePaths: [] });
    const result = await h.host.run({ files: [{ fileName: 'a.png', base64: base64('x') }] });
    expect(result).toEqual({ canceled: true });
    expect(h.fs.dirs.size).toBe(0);
    expect(h.openPath).not.toHaveBeenCalled();
  });

  it('弹 openDirectory/createDirectory，正常写并把文件夹打开', async () => {
    const h = makeHost({ canceled: false, filePaths: [FOLDER] });
    const result = await h.host.run({
      files: [
        { fileName: 'a.png', base64: base64('hello') },
        { fileName: 'b.jpg', base64: base64('world') },
      ],
    });
    expect(h.dialog.calls[0]).toMatchObject({
      properties: ['openDirectory', 'createDirectory'],
    });
    expect(result).toEqual({
      folder: FOLDER,
      written: ['a.png', 'b.jpg'],
      failed: [],
    });
    expect(h.fs.files.get(join(FOLDER, 'a.png'))).toEqual(new Uint8Array(Buffer.from('hello')));
    expect(h.openPath).toHaveBeenCalledWith(FOLDER);
  });

  it('撞名加「 (2)」「 (3)」序号，不覆盖已有文件', async () => {
    const h = makeHost({ canceled: false, filePaths: [FOLDER] }, [join(FOLDER, 'a.png')]);
    const result = await h.host.run({
      files: [
        { fileName: 'a.png', base64: base64('1') },
        { fileName: 'a.png', base64: base64('2') },
      ],
    });
    expect(result).toMatchObject({ written: ['a (2).png', 'a (3).png'], failed: [] });
    expect(h.fs.files.get(join(FOLDER, 'a.png'))).toEqual(new Uint8Array());
  });

  it('非法文件名和坏 base64 记进 failed，不写盘', async () => {
    const h = makeHost({ canceled: false, filePaths: [FOLDER] });
    const result = await h.host.run({
      files: [
        { fileName: '../x.png', base64: base64('x') },
        { fileName: 'a.gif', base64: base64('x') },
        { fileName: 'ok.png', base64: '!!!' },
      ],
    });
    expect(result).toMatchObject({
      folder: FOLDER,
      written: [],
      failed: [
        { fileName: '../x.png', reason: '文件名不能包含路径分隔符' },
        { fileName: 'a.gif', reason: '只认 png、jpg、webp、svg 图片和 mp4、webm 视频' },
        { fileName: 'ok.png', reason: 'base64 格式不对' },
      ],
    });
    expect(h.fs.files.size).toBe(0);
  });

  it('最多 200 张，多出来的记 failed', async () => {
    const files = Array.from({ length: 201 }, (_, i) => ({
      fileName: '图' + i + '.png',
      base64: base64('x'),
    }));
    const h = makeHost({ canceled: false, filePaths: [FOLDER] });
    const result = await h.host.run({ files });
    const written = result && 'written' in result ? result.written : [];
    const failed = result && 'failed' in result ? result.failed : [];
    expect(written).toHaveLength(200);
    expect(failed).toEqual([{ fileName: '图200.png', reason: '超过 200 张上限' }]);
  });
});

import { Buffer } from 'node:buffer';
import { join } from 'node:path';
import type {
  CanvasExportArgs,
  CanvasExportCanceled,
  CanvasExportFailed,
  CanvasExportResult,
} from '@feng/contracts';

/**
 * 画布导出的宿主底座：外壳弹选文件夹、把图片、矢量图、视频按安全文件名写进去、写完打开那个文件夹。
 * 界面只给文件名和 base64（经 canvas:exportFiles 直传，不走 64 KB 上限的命令通道）；
 * 路径穿越、非法文件名、超量超大都在这一层挡掉。
 */

/** 一次最多写 200 张；单张解码后上限 100 MiB。 */
export const MAX_CANVAS_EXPORT_FILES = 200;
export const MAX_CANVAS_EXPORT_BYTES = 100 * 1024 * 1024;

/** 只认这几种扩展名：图片、矢量图（svg）、视频（mp4、webm）。 */
const EXPORT_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'svg', 'mp4', 'webm']);

/** 和 store.mjs 的 WINDOWS_RESERVED 同一份。 */
const WINDOWS_RESERVED = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

/** 文件名不合法时给原因，合法回 null。只认 png、jpg、jpeg、webp、svg、mp4、webm。 */
export function canvasExportFileNameError(name: unknown): string | null {
  if (typeof name !== 'string' || name === '') return '文件名不能为空';
  if (name.includes('/') || name.includes('\\')) return '文件名不能包含路径分隔符';
  if (name.includes('..')) return '文件名不能包含 ..';
  // eslint-disable-next-line no-control-regex -- 控制字符同样不能进文件名
  if (/[<>:"|?*\u0000-\u001f]/u.test(name)) return '文件名包含 Windows 非法字符';
  if (/[ .]$/u.test(name)) return '文件名不能以空格或点结尾';
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || !EXPORT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase())) {
    return '只认 png、jpg、webp、svg 图片和 mp4、webm 视频';
  }
  if (WINDOWS_RESERVED.has(name.split('.')[0]!.toUpperCase())) {
    return '文件名不能用系统保留名';
  }
  return null;
}

export interface CanvasExportDialogOpenResult {
  readonly canceled: boolean;
  readonly filePaths: readonly string[];
}

export interface CanvasExportDialog {
  showOpenDialog(options: {
    readonly title: string;
    readonly properties: readonly ('openDirectory' | 'createDirectory')[];
  }): Promise<CanvasExportDialogOpenResult>;
}

export interface CanvasExportFs {
  exists(path: string): Promise<boolean>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<unknown>;
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
}

export interface CanvasExportHostDeps {
  readonly dialog: CanvasExportDialog;
  readonly fs: CanvasExportFs;
  readonly openPath: (path: string) => void | Promise<unknown>;
}

export interface CanvasExportHost {
  run(args: CanvasExportArgs): Promise<CanvasExportResult | CanvasExportCanceled>;
}

type Decoded = { ok: true; bytes: Uint8Array } | { ok: false; reason: string };

/** base64 可带 data URL 前缀；格式坏、超 100 MB 都给原因。 */
function decodeBase64(raw: unknown): Decoded {
  if (typeof raw !== 'string') return { ok: false, reason: '没有图片数据' };
  const base64 = raw.replace(/^data:[^,]*,/u, '').replace(/\s/gu, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(base64) || base64.length % 4 !== 0) {
    return { ok: false, reason: 'base64 格式不对' };
  }
  if (base64.length > Math.ceil(MAX_CANVAS_EXPORT_BYTES / 3) * 4) {
    return { ok: false, reason: '单张超过 100 MB' };
  }
  const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
  if (bytes.length > MAX_CANVAS_EXPORT_BYTES) {
    return { ok: false, reason: '单张超过 100 MB' };
  }
  return { ok: true, bytes };
}

/** 撞名就在扩展名前加「 (2)」「 (3)」……；不覆盖已有文件。 */
async function uniqueName(fs: CanvasExportFs, dir: string, name: string): Promise<string> {
  let candidate = name;
  let sequence = 1;
  while (await fs.exists(join(dir, candidate))) {
    sequence += 1;
    const dot = name.lastIndexOf('.');
    candidate =
      dot > 0
        ? name.slice(0, dot) + ' (' + sequence + ')' + name.slice(dot)
        : name + ' (' + sequence + ')';
  }
  return candidate;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createCanvasExportHost(deps: CanvasExportHostDeps): CanvasExportHost {
  const { dialog, fs, openPath } = deps;

  return {
    async run(args) {
      const picked = await dialog.showOpenDialog({
        title: '选文件夹保存画布图片',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (picked.canceled || picked.filePaths.length === 0) return { canceled: true };
      const folder = picked.filePaths[0]!;
      await fs.mkdir(folder, { recursive: true });

      const written: string[] = [];
      const failed: CanvasExportFailed[] = [];
      const files = Array.isArray(args.files) ? args.files : [];
      for (const item of files) {
        const record = isRecord(item) ? item : {};
        const rawName = record['fileName'];
        const name = typeof rawName === 'string' ? rawName : '';
        if (written.length + failed.length >= MAX_CANVAS_EXPORT_FILES) {
          failed.push({ fileName: name, reason: '超过 200 张上限' });
          continue;
        }
        const invalid = canvasExportFileNameError(rawName);
        if (invalid !== null) {
          failed.push({ fileName: name, reason: invalid });
          continue;
        }
        const decoded = decodeBase64(record['base64']);
        if (!decoded.ok) {
          failed.push({ fileName: name, reason: decoded.reason });
          continue;
        }
        const target = await uniqueName(fs, folder, name);
        try {
          await fs.writeFile(join(folder, target), decoded.bytes);
          written.push(target);
        } catch {
          failed.push({ fileName: name, reason: '写入失败' });
        }
      }

      await openPath(folder);
      return { folder, written, failed };
    },
  };
}

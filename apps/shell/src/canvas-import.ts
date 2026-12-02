import { join } from 'node:path';
import type {
  CanvasImportArgs,
  CanvasImportCanceled,
  CanvasImportFile,
  CanvasImportResult,
  CanvasImportSkipped,
} from '@feng/contracts';

/**
 * 画布导入的宿主底座：外壳弹选图对话框、按数据文件夹算出素材目录、拷文件、读宽高。
 * 插件只给画布名；绝对路径、符号链接、大小和张数上限都由这里挡掉。
 */

/** 一次最多拷 20 张；单张上限 50 MiB。 */
export const MAX_CANVAS_IMPORT_FILES = 20;
export const MAX_CANVAS_IMPORT_BYTES = 50 * 1024 * 1024;

/** 和 plugins/canvas/server/store.mjs 的 WINDOWS_RESERVED 同一份。 */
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

/** 不合法时给原因（照 store.mjs 的 canvasNameValid 那套），合法回 null。 */
export function canvasNameError(name: unknown): string | null {
  if (typeof name !== 'string' || name.trim() === '') return '画布名不能为空';
  if ([...name].length > 60) return '画布名最多 60 字';
  if (name.includes('/') || name.includes('\\')) return '画布名不能包含路径分隔符';
  if (name.includes('..')) return '画布名不能包含 ..';
  if (/[ .]$/u.test(name)) return '画布名不能以空格或点结尾';
  const stem = name.split('.')[0]!.toUpperCase();
  if (WINDOWS_RESERVED.has(stem)) return '画布名不能用系统保留名';
  return null;
}

export function canvasNameValid(name: unknown): name is string {
  return canvasNameError(name) === null;
}

/** Windows 文件名不认的字符换成 -；只取路径最后一段，结尾的空格和点也去掉。 */
export function safeAssetName(name: string): string {
  const base = name.split(/[\\/]/u).pop() ?? '';
  const cleaned = base
    // eslint-disable-next-line no-control-regex -- 控制字符同样不能进文件名
    .replace(/[<>:"\\|?*\u0000-\u001f]/gu, '-')
    .replace(/[ .]+$/gu, '')
    .trim();
  if (cleaned === '') return '图片';
  return cleaned.slice(0, 120);
}

export interface CanvasImportOpenResult {
  readonly canceled: boolean;
  readonly filePaths: readonly string[];
}

export interface CanvasImportDialog {
  showOpenDialog(options: {
    readonly title: string;
    readonly filters: readonly { readonly name: string; readonly extensions: readonly string[] }[];
    readonly properties: readonly ('openFile' | 'multiSelections')[];
  }): Promise<CanvasImportOpenResult>;
}

export interface CanvasImportFs {
  lstat(path: string): Promise<{ isSymbolicLink(): boolean }>;
  stat(path: string): Promise<{ size: number }>;
  exists(path: string): Promise<boolean>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<unknown>;
  copyFile(from: string, to: string): Promise<void>;
  readFile(path: string): Promise<Uint8Array>;
}

export interface CanvasImportNativeImage {
  createFromBuffer(buffer: Uint8Array): {
    getSize?(): { width: number; height: number } | undefined;
  };
}

export interface CanvasImportHostDeps {
  /** 画布根目录：插件数据/canvas/画布，和画布插件后端同一处；不放「我的」，程序不往那里写。 */
  readonly canvasRoot: string;
  readonly dialog: CanvasImportDialog;
  readonly fs: CanvasImportFs;
  readonly nativeImage: CanvasImportNativeImage;
  readonly now?: () => number;
}

export interface CanvasImportHost {
  run(args: CanvasImportArgs): Promise<CanvasImportResult | CanvasImportCanceled>;
}

/** 撞名就在扩展名前加 -1、-2……；不覆盖已有文件。 */
async function uniqueName(
  fs: CanvasImportFs,
  dir: string,
  name: string,
): Promise<string> {
  let candidate = name;
  let sequence = 0;
  while (await fs.exists(join(dir, candidate))) {
    sequence += 1;
    const dot = name.lastIndexOf('.');
    candidate =
      dot > 0 ? `${name.slice(0, dot)}-${sequence}${name.slice(dot)}` : `${name}-${sequence}`;
  }
  return candidate;
}

export function createCanvasImportHost(deps: CanvasImportHostDeps): CanvasImportHost {
  const { canvasRoot, dialog, fs, nativeImage } = deps;
  const now = deps.now ?? (() => Date.now());

  return {
    async run(args) {
      const canvas = args.canvas;
      const invalid = canvasNameError(canvas);
      if (invalid !== null) throw new Error(invalid);

      const canvasDir = join(canvasRoot, canvas);
      const assets = join(canvasDir, '素材');
      if (!(await fs.exists(join(canvasDir, '画布.json')))) throw new Error('画布不存在');

      const picked = await dialog.showOpenDialog({
        title: '选图片放进画布',
        filters: [
          { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'] },
        ],
        properties: ['openFile', 'multiSelections'],
      });
      if (picked.canceled) return { canceled: true };

      await fs.mkdir(assets, { recursive: true });

      const files: CanvasImportFile[] = [];
      const skipped: CanvasImportSkipped[] = [];
      const stamp = String(now());

      for (const source of picked.filePaths) {
        const name = source.split(/[\\/]/u).pop() ?? source;
        if (files.length >= MAX_CANVAS_IMPORT_FILES) {
          skipped.push({ name, reason: '超过 20 张上限' });
          continue;
        }
        try {
          if ((await fs.lstat(source)).isSymbolicLink()) {
            skipped.push({ name, reason: '不跟随符号链接' });
            continue;
          }
          const size = (await fs.stat(source)).size;
          if (!Number.isFinite(size)) {
            skipped.push({ name, reason: '文件大小无效' });
            continue;
          }
          if (size > MAX_CANVAS_IMPORT_BYTES) {
            skipped.push({ name, reason: '单张超过 50 MB' });
            continue;
          }
        } catch {
          skipped.push({ name, reason: '读不到文件' });
          continue;
        }

        const target = await uniqueName(fs, assets, `${stamp}-${safeAssetName(name)}`);
        try {
          await fs.copyFile(source, join(assets, target));
        } catch {
          skipped.push({ name, reason: '拷贝失败' });
          continue;
        }

        let size: { width: number; height: number } | undefined;
        try {
          size = nativeImage.createFromBuffer(await fs.readFile(source)).getSize?.();
        } catch {
          size = undefined;
        }
        const dimensions =
          size !== undefined &&
          Number.isInteger(size.width) && size.width > 0 &&
          Number.isInteger(size.height) && size.height > 0
            ? { width: size.width, height: size.height }
            : undefined;
        files.push({
          relative: `素材/${target}`,
          ...(dimensions ?? {}),
        });
      }

      return { files, skipped };
    },
  };
}

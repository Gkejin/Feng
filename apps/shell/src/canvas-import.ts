import { Buffer } from 'node:buffer';
import { dirname, isAbsolute, join } from 'node:path';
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

/** 画布素材认的图片扩展名，选图对话框和粘贴落盘共用这一份。 */
const ASSET_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'] as const;
/** 粘贴、拖入、画布里截帧拼接出来的视频也经 putAssets 落盘；选图窗和按路径放仍只收图片。 */
const VIDEO_EXTENSIONS = ['mp4', 'webm'] as const;
const PUT_EXTENSIONS: readonly string[] = [...ASSET_EXTENSIONS, ...VIDEO_EXTENSIONS];
/** base64 串超过这个长度，解码后必定大于 50 MiB，先挡掉免得白解一遍。 */
const MAX_ASSET_BASE64_LEN = Math.ceil((MAX_CANVAS_IMPORT_BYTES * 4) / 3);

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
  if (isAbsolute(name)) return '画布名不能是绝对路径';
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
    /** 起始目录：上次从这里选过图的文件夹，没有就取最近一次「放进画布」那张图的文件夹；都没有不给。 */
    readonly defaultPath?: string;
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
  /** 粘贴、拖入落盘用：把字节写进素材目录；只导入文件时可以不给。 */
  writeFile?(path: string, bytes: Uint8Array): Promise<void>;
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

/** putAssets 放进画布的那一份：原文件名 + 相对路径 + 宽高（svg 往往读不到宽高就不给）。 */
export interface CanvasPutAssetFile {
  readonly fileName: string;
  readonly relative: string;
  readonly width?: number;
  readonly height?: number;
}
/** putAssets 的返回：放进去的逐张列出，没放的带原因，和 canvas.import 的路数一致。 */
export interface CanvasPutAssetResult {
  readonly files: readonly CanvasPutAssetFile[];
  readonly skipped: readonly CanvasImportSkipped[];
}

export interface CanvasImportHost {
  run(args: CanvasImportArgs): Promise<CanvasImportResult | CanvasImportCanceled>;
  /**
   * 渲染进程把图片 base64 经 IPC 直接交外壳落盘，绕开基座 ws 的 64 KB 上限；
   * 也收 paths：对话里图片路径「放进画布」，照选图导入的规矩从本机路径拷进素材。
   */
  putAssets(args: {
    readonly canvas: string;
    readonly files?: readonly { readonly fileName: string; readonly base64: string }[];
    readonly paths?: readonly string[];
  }): Promise<CanvasPutAssetResult>;
}

/** 选图窗起始目录记在画布根目录旁边这份文件里：picked 是上次选图的文件夹，placed 是上次放进画布那张图的文件夹。 */
export const PICK_MEMORY_FILE = '选图位置.json';

/** 选图窗标题：说清只收图片，网页和文档要先导出。 */
export const PICK_DIALOG_TITLE = '选图片放进画布（网页和文档请先导出成图片）';

/** 扩展名是不是画布认的图片。 */
export function isCanvasImagePath(path: string): boolean {
  const name = path.split(/[\\/]/u).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return (
    dot > 0 && (ASSET_EXTENSIONS as readonly string[]).includes(name.slice(dot + 1).toLowerCase())
  );
}

interface PickMemory {
  readonly picked?: string;
  readonly placed?: string;
}

/** 选图窗起始目录：上次选过图的文件夹 → 最近一次放进画布那张图的文件夹 → 不给（系统默认）。 */
export function pickStartDir(memory: PickMemory): string | undefined {
  return memory.picked ?? memory.placed;
}

/** 撞名就在扩展名前加 -1、-2……；不覆盖已有文件。 */
async function uniqueName(fs: CanvasImportFs, dir: string, name: string): Promise<string> {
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

/** 落盘一张素材：安全名+撞名序号，字节写进素材目录，回相对路径和 nativeImage 宽高。 */
async function saveAsset(
  fs: CanvasImportFs,
  nativeImage: CanvasImportNativeImage,
  assets: string,
  name: string,
  stamp: string,
  bytes: Uint8Array,
  write: (target: string) => Promise<void>,
): Promise<{ relative: string; width?: number; height?: number }> {
  const target = await uniqueName(fs, assets, `${stamp}-${safeAssetName(name)}`);
  await write(target);
  let size: { width: number; height: number } | undefined;
  try {
    size = nativeImage.createFromBuffer(bytes).getSize?.();
  } catch {
    size = undefined;
  }
  const dimensions =
    size !== undefined &&
    Number.isInteger(size.width) &&
    size.width > 0 &&
    Number.isInteger(size.height) &&
    size.height > 0
      ? { width: size.width, height: size.height }
      : undefined;
  return { relative: `素材/${target}`, ...(dimensions ?? {}) };
}

/** IPC 传来的文件列表：运行时确认为数组，类型上仍保留每个文件的字段。 */
function isAssetFileList(
  value: unknown,
): value is readonly { readonly fileName: string; readonly base64: string }[] {
  return Array.isArray(value);
}

export function createCanvasImportHost(deps: CanvasImportHostDeps): CanvasImportHost {
  const { canvasRoot, dialog, fs, nativeImage } = deps;
  const now = deps.now ?? (() => Date.now());
  const memoryPath = join(dirname(canvasRoot), PICK_MEMORY_FILE);

  async function readMemory(): Promise<PickMemory> {
    try {
      const parsed: unknown = JSON.parse(
        Buffer.from(await fs.readFile(memoryPath)).toString('utf8'),
      );
      if (typeof parsed !== 'object' || parsed === null) return {};
      const record = parsed as Record<string, unknown>;
      const dir = (value: unknown) =>
        typeof value === 'string' && isAbsolute(value) ? value : undefined;
      const picked = dir(record['picked']);
      const placed = dir(record['placed']);
      return {
        ...(picked === undefined ? {} : { picked }),
        ...(placed === undefined ? {} : { placed }),
      };
    } catch {
      return {};
    }
  }

  /** 记一笔起始目录；写不下只是下次选图窗从系统默认开，不挡导入。 */
  async function remember(key: keyof PickMemory, dir: string): Promise<void> {
    if (fs.writeFile === undefined) return;
    try {
      const next = { ...(await readMemory()), [key]: dir };
      await fs.writeFile(memoryPath, Buffer.from(JSON.stringify(next, null, 2), 'utf8'));
    } catch {
      // 记不下不影响这次导入
    }
  }

  /** 从本机路径拷一张进素材：挡符号链接、大小无效、超过 50 MB；读不到字节只是不给宽高。 */
  async function copyFromPath(
    source: string,
    assets: string,
    stamp: string,
  ): Promise<CanvasImportFile | CanvasImportSkipped> {
    const name = source.split(/[\\/]/u).pop() ?? source;
    try {
      if ((await fs.lstat(source)).isSymbolicLink()) return { name, reason: '不跟随符号链接' };
      const size = (await fs.stat(source)).size;
      if (!Number.isFinite(size)) return { name, reason: '文件大小无效' };
      if (size > MAX_CANVAS_IMPORT_BYTES) return { name, reason: '单张超过 50 MB' };
    } catch {
      return { name, reason: '读不到文件' };
    }
    let bytes: Uint8Array = new Uint8Array();
    try {
      bytes = await fs.readFile(source);
    } catch {
      // 字节读不到就不给宽高，文件照常拷
    }
    try {
      return await saveAsset(fs, nativeImage, assets, name, stamp, bytes, (target) =>
        fs.copyFile(source, join(assets, target)),
      );
    } catch {
      return { name, reason: '拷贝失败' };
    }
  }

  return {
    async run(args) {
      const canvas = args.canvas;
      const invalid = canvasNameError(canvas);
      if (invalid !== null) throw new Error(invalid);

      const canvasDir = join(canvasRoot, canvas);
      const assets = join(canvasDir, '素材');
      if (!(await fs.exists(join(canvasDir, '画布.json')))) throw new Error('画布不存在');

      const start = pickStartDir(await readMemory());
      const picked = await dialog.showOpenDialog({
        title: PICK_DIALOG_TITLE,
        ...(start === undefined ? {} : { defaultPath: start }),
        filters: [{ name: '图片', extensions: [...ASSET_EXTENSIONS] }],
        properties: ['openFile', 'multiSelections'],
      });
      if (picked.canceled) return { canceled: true };
      const first = picked.filePaths[0];
      if (first !== undefined) await remember('picked', dirname(first));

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
        const copied = await copyFromPath(source, assets, stamp);
        if ('reason' in copied) skipped.push(copied);
        else files.push(copied);
      }

      return { files, skipped };
    },

    async putAssets(args) {
      const invalid = canvasNameError(args.canvas);
      if (invalid !== null) throw new Error(invalid);
      const canvasDir = join(canvasRoot, args.canvas);
      const assets = join(canvasDir, '素材');
      if (!(await fs.exists(join(canvasDir, '画布.json')))) throw new Error('画布不存在');
      const list = args.files ?? [];
      if (!isAssetFileList(list)) throw new Error('素材文件列表不合法');
      const paths = args.paths ?? [];
      if (!Array.isArray(paths)) throw new Error('素材路径列表不合法');
      await fs.mkdir(assets, { recursive: true });
      const stamp = String(now());
      const files: CanvasPutAssetFile[] = [];
      const skipped: CanvasImportSkipped[] = [];
      // 按本机路径放：只收绝对路径的图片，其余照选图导入的规矩（符号链接、50 MB、张数）。
      for (const source of paths as readonly unknown[]) {
        if (typeof source !== 'string' || !isAbsolute(source)) {
          skipped.push({
            name: typeof source === 'string' ? source : '未知文件',
            reason: '不是本机完整路径',
          });
          continue;
        }
        const name = source.split(/[\\/]/u).pop() ?? source;
        if (!isCanvasImagePath(source)) {
          skipped.push({
            name,
            reason: `只能放图片（${ASSET_EXTENSIONS.map((e) => e.toUpperCase()).join('、')}）`,
          });
          continue;
        }
        if (files.length >= MAX_CANVAS_IMPORT_FILES) {
          skipped.push({ name, reason: `一次最多放 ${MAX_CANVAS_IMPORT_FILES} 张` });
          continue;
        }
        const copied = await copyFromPath(source, assets, stamp);
        if ('reason' in copied) {
          skipped.push(copied);
          continue;
        }
        files.push({ fileName: name, ...copied });
        await remember('placed', dirname(source));
      }
      for (const file of list) {
        const name = file?.fileName;
        const base64 = file?.base64;
        if (typeof name !== 'string' || typeof base64 !== 'string') {
          skipped.push({
            name: typeof name === 'string' ? name : '未知文件',
            reason: '素材文件不合法',
          });
          continue;
        }
        if (files.length >= MAX_CANVAS_IMPORT_FILES) {
          skipped.push({ name, reason: `一次最多放 ${MAX_CANVAS_IMPORT_FILES} 张` });
          continue;
        }
        const ext = name.split('.').pop()?.toLowerCase() ?? '';
        if (!PUT_EXTENSIONS.includes(ext)) {
          skipped.push({
            name,
            reason: `只能放图片或视频（${PUT_EXTENSIONS.map((e) => e.toUpperCase()).join('、')}）`,
          });
          continue;
        }
        if (base64.length > MAX_ASSET_BASE64_LEN) {
          skipped.push({ name, reason: '超过 50 MB' });
          continue;
        }
        const bytes = Buffer.from(base64, 'base64');
        if (bytes.length > MAX_CANVAS_IMPORT_BYTES) {
          skipped.push({ name, reason: '超过 50 MB' });
          continue;
        }
        try {
          const saved = await saveAsset(fs, nativeImage, assets, name, stamp, bytes, (target) => {
            if (fs.writeFile === undefined) throw new Error('外壳不支持写入素材');
            return fs.writeFile(join(assets, target), bytes);
          });
          files.push({ fileName: name, ...saved });
        } catch {
          skipped.push({ name, reason: '拷贝失败' });
          continue;
        }
      }
      return { files, skipped };
    },
  };
}
